import type {
  RemoteProfilePeer,
  RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import { LastingFailure } from "../../../../packages/client/src/lasting-failure.ts";
import { StaleProfileReply } from "../../../../packages/client/src/remote-profile-peer/peer-state.ts";
import { PrivateRuntimeRpcError } from "../../../../packages/client/src/remote-profile-peer/wire.ts";
import { PICKS_ORDINARY } from "../../../../packages/protocol/src/private-stream.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { ClientStore } from "../state/client-store.ts";
import { postNotice } from "../state/notice.ts";

/** The session a window asks for when it opens a runtime, which on its own picks one for the folder. */
export interface NamedSession {
  /** Absent for a private window that opens none by name: it gets a new one. */
  readonly id?: string | undefined;
  /** Whether the window is private now, and so may only start private sessions. */
  readonly private: boolean;
  /** Told the id of a session started for the window, before anything is sent to it. */
  readonly started: (id: string) => void;
}

/** The runtime's code for a session it does not have, or whose folder or profile it cannot open. */
const UNAVAILABLE = -32004;
/** Its code for a folder that is not there; the message is lost on the way. */
const NO_FOLDER = -32602;
/** Its code while it waits for admitted work before it leaves. */
const DRAINING = -32011;
const UNKNOWN_METHOD = -32601;

/** The code of a refusal of the request itself; undefined when the line broke or the runtime is leaving. */
const refusalCode = (error: unknown): number | undefined =>
  error instanceof PrivateRuntimeRpcError && error.code !== DRAINING ? error.code : undefined;

interface Runtime<Read> {
  readonly peer: Pick<
    RemoteProfilePeer,
    "openWorkspace" | "openSession" | "createSession" | "getSessionMetadata"
  >;
  readonly request: (method: string, params: ControlObject) => Promise<unknown>;
  readonly read: (workspace?: string) => Promise<Read>;
}
type Reading = readonly [RemoteWorkspaceSnapshot, ...unknown[]];

/** Whether the runtime may put a window in a private session by itself, without saying so. */
export const olderRuntime = (connection: Pick<PrivateLocalConnection, "features">): boolean =>
  connection.features?.includes(PICKS_ORDINARY) !== true;

/** Has the sessions the window starts marked private from the start; false when the runtime cannot. */
const markPrivate = ({ request }: Pick<Runtime<unknown>, "request">): Promise<boolean> =>
  request("client.window.policy.set", { privateSessions: true }).then(
    () => true,
    () => false,
  );

/**
 * Opens `workspace` in the `named` session, else in the one the runtime picks. A private window never
 * goes in that one, nor any window on an older runtime: it is not read, a new session takes its place,
 * and without one the window does not open.
 */
export async function openIn<Read extends Reading>(
  runtime: Runtime<Read> & { readonly connection: Pick<PrivateLocalConnection, "features"> },
  workspace: string,
  named: NamedSession | undefined,
): Promise<Read> {
  const { peer, read } = runtime;
  if (named?.id !== undefined) return openNamed(runtime, workspace, { ...named, id: named.id });
  const older = olderRuntime(runtime.connection);
  if (named?.private !== true && !older) return read(workspace);
  const { profile, projection } = (await peer.openWorkspace(workspace)).runtime;
  // An older runtime is told with the rest of the settings; the window erases the session either way.
  if (named?.private === true) await markPrivate(runtime);
  try {
    const fresh = await peer.createSession(profile.id);
    named?.started(fresh.runtime.projection.identity.sessionId);
  } catch (cause) {
    throw new Error(
      older
        ? `the SyPi runtime running here is an older version. It opened session ${projection.identity.sessionId}, which may be private, and could not start a new one, so nothing was sent; close every SyPi window and start it again`
        : `no private session could be started, so nothing was sent: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
  return read();
}

/**
 * Why the session `id` was not opened, or undefined when the refusal means that it no longer exists.
 * The runtime refuses one it still has saved in the same way. A broken line says nothing about the
 * session, so it is thrown as it is.
 */
async function whyNotOpened(
  peer: Pick<RemoteProfilePeer, "getSessionMetadata">,
  id: string,
  refusal: unknown,
): Promise<Error | undefined> {
  const code = refusalCode(refusal);
  if (code === undefined) throw refusal;
  const because = `session ${id} was not opened: `;
  if (code !== UNAVAILABLE) {
    const Kind = code === UNKNOWN_METHOD ? LastingFailure : Error;
    return new Kind(`${because}${(refusal as Error).message}`, { cause: refusal });
  }
  const saved = await peer.getSessionMetadata?.(id).catch((error: unknown) => {
    if (refusalCode(error) === undefined) throw error;
    return undefined;
  });
  return saved === null
    ? undefined
    : new LastingFailure(
        `${because}it is still saved, but it is open in a private window, works in another folder, or its profile was deleted`,
        { cause: refusal },
      );
}

/**
 * Opens `workspace` in the named session, or in a new one when that is gone. Throws unless the
 * runtime then says it serves this very session: the window must not go on in another one.
 */
export async function openNamed<Read extends Reading>(
  runtime: Runtime<Read>,
  workspace: string,
  named: NamedSession & { readonly id: string },
): Promise<Read> {
  const { peer, read } = runtime;
  const picked = await peer.openWorkspace(workspace).catch((error: unknown) => {
    if (refusalCode(error) !== NO_FOLDER) throw error;
    throw new LastingFailure(`there is no folder at ${workspace}`, { cause: error });
  });
  // Before anything can be sent: a session is marked private with its first message.
  const marks = !named.private || (await markPrivate(runtime));
  let expected = named.id;
  try {
    // Not only while the runtime is idle: other windows may be at work, and this one's run too.
    await peer.openSession(named.id);
  } catch (error) {
    if (!(error instanceof StaleProfileReply)) {
      const why = await whyNotOpened(peer, named.id, error);
      if (why !== undefined) throw why;
      if (!marks)
        throw new LastingFailure("this runtime cannot start a private session", { cause: error });
      const fresh = await peer.createSession(picked.runtime.profile.id);
      expected = fresh.runtime.projection.identity.sessionId;
      named.started(expected);
    }
  }
  const opened = await read();
  if (opened[0].runtime.projection.identity.sessionId !== expected)
    throw new Error("the runtime opened another session than this window's");
  return opened;
}

/** What holds the unsent attachments of a window, by session. */
const carried = new WeakMap<ClientStore, readonly { move(from: string, to: string): void }[]>();

/** Attachments not sent yet follow the window of `client` when its session is replaced. */
export function carryToReplacement(
  client: ClientStore,
  carry: readonly { move(from: string, to: string): void }[],
): void {
  carried.set(client, carry);
}

/**
 * When the session served, `to`, is not the one asked for, `from`, it replaces a lost one: moves the
 * screen there, both say so, and what is typed or attached but not sent comes along.
 */
export function showReplacement(
  client: ClientStore,
  from: string | undefined,
  to: string | undefined,
  why = "no longer exists",
): void {
  if (from === undefined || to === undefined || from === to) return;
  postNotice(
    client,
    `[SyPi warning] This session ${why}. The text above is not part of the session that follows.`,
  );
  client.setDraft(to, client.get().ui[from]?.draft ?? "");
  client.setDraft(from, "");
  for (const drafts of carried.get(client) ?? []) drafts.move(from, to);
  client.switchSession(to);
  postNotice(
    client,
    `[SyPi warning] The session this window was in ${why}, so this is another one. The agent knows nothing of what came before.`,
  );
}
