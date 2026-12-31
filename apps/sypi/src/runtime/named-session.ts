import type {
  RemoteProfilePeer,
  RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { StaleProfileReply } from "../../../../packages/client/src/remote-profile-peer/peer-state.ts";
import { PrivateRuntimeRpcError } from "../../../../packages/client/src/remote-profile-peer/wire.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { ClientStore } from "../state/client-store.ts";
import { postNotice } from "../state/notice.ts";

/** The session a window names when it opens a runtime, which on its own picks one for the folder. */
export interface NamedSession {
  readonly id: string;
  /** Whether the window is private, and so may only start a private session in place of a lost one. */
  readonly private: boolean;
  /** Told the id of a session started because the named one is gone, before anything is sent to it. */
  readonly started: (id: string) => void;
}

/** The runtime's code for a session it does not have, or whose folder or profile it cannot open. */
const UNAVAILABLE = -32004;

/**
 * Opens `workspace` in the named session, or in a new one when that is gone. Throws unless the
 * runtime then says it serves this very session: the window must not go on in another one.
 */
export async function openNamed<Read extends readonly [RemoteWorkspaceSnapshot, ...unknown[]]>(
  runtime: {
    readonly peer: Pick<RemoteProfilePeer, "openWorkspace" | "openSession" | "createSession">;
    readonly request: (method: string, params: ControlObject) => Promise<unknown>;
    readonly read: () => Promise<Read>;
  },
  workspace: string,
  named: NamedSession,
): Promise<Read> {
  const { peer, request, read } = runtime;
  const picked = await peer.openWorkspace(workspace);
  // Before anything can be sent: a session is marked private with its first message.
  const marks =
    !named.private ||
    (await request("client.window.policy.set", { privateSessions: true }).then(
      () => true,
      () => false,
    ));
  let expected = named.id;
  try {
    // Not only while the runtime is idle: other windows may be at work, and this one's run too.
    await peer.openSession(named.id);
  } catch (error) {
    if (error instanceof PrivateRuntimeRpcError && error.code === UNAVAILABLE) {
      if (!marks) throw new Error("this runtime cannot start a private session", { cause: error });
      const fresh = await peer.createSession(picked.runtime.profile.id);
      expected = fresh.runtime.projection.identity.sessionId;
      named.started(expected);
    } else if (!(error instanceof StaleProfileReply)) {
      throw new Error("the runtime did not open this window's session", { cause: error });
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
): void {
  if (from === undefined || to === undefined || from === to) return;
  postNotice(
    client,
    "[SyPi warning] This session no longer exists. The text above is not part of the new session that follows.",
  );
  client.setDraft(to, client.get().ui[from]?.draft ?? "");
  client.setDraft(from, "");
  for (const drafts of carried.get(client) ?? []) drafts.move(from, to);
  client.switchSession(to);
  postNotice(
    client,
    "[SyPi warning] The session this window was in no longer exists, so this is a new one. The agent knows nothing of what came before.",
  );
}
