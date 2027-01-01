import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import type {
  RemoteProfilePeer,
  RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { ForkControl } from "./fork-control.ts";
import type { HandoffControl } from "./handoff-control.ts";
import { failure, type LibrarySession, type SessionSwitch } from "./control.ts";
import { sideOutcome } from "./side-control.ts";
import { loadRecordedSession } from "./recorded.ts";
import { showReplacement, type NamedSession } from "./named-session.ts";
import { reread } from "./reread.ts";
import { StaleProfileReply } from "../../../../packages/client/src/remote-profile-peer/peer-state.ts";

/** What the switch needs to know about the session the connection serves now. */
export interface ActiveSession {
  readonly identity: EventHistoryIdentity;
  readonly profileId: string;
  /** Whether a run or the user's own shell command is working in it. */
  readonly busy: boolean;
  /** Whether the runtime handed over any transcript for it. */
  readonly hasTranscript: boolean;
}

export interface SessionSwitchDeps {
  readonly peer: RemoteProfilePeer;
  readonly client: ClientStore;
  /** The session now served; `undefined` before the first snapshot. */
  readonly active: () => ActiveSession | undefined;
  /** Makes the runtime's answer to a switch the connection's current snapshot. */
  readonly adopt: (opened: RemoteWorkspaceSnapshot) => Promise<void>;
}

type Refusal = { readonly ok: false; readonly reason: string };

/**
 * The runtime serves one session per connection. Switching opens another session, which brings its
 * own profile along: the composer then continues it, in-flight work of the one left keeps its own
 * snapshot, and nothing is replayed. A busy session is never left behind; the user stops it first.
 */
export function sessionSwitching(deps: SessionSwitchDeps): {
  resume: (target: Pick<LibrarySession, "id" | "title">) => Promise<SessionSwitch>;
  newSession: (options?: { readonly leaveRunning?: boolean }) => Promise<SessionSwitch>;
  fork: ForkControl;
  handoff: HandoffControl;
} {
  const leave = (
    leaveRunning = false,
  ): { readonly now: ActiveSession } | { readonly refusal: Refusal } => {
    const now = deps.active();
    if (now === undefined) return { refusal: { ok: false, reason: "no session is open" } };
    if (now.busy && !leaveRunning) {
      return {
        refusal: { ok: false, reason: "a run is active; stop it before switching sessions" },
      };
    }
    return { now };
  };
  const arrived = async (opened: RemoteWorkspaceSnapshot): Promise<SessionSwitch> => {
    await deps.adopt(opened);
    return { ok: true, sessionId: opened.runtime.projection.identity.sessionId };
  };

  return {
    async resume(target) {
      const now = deps.active();
      if (target.id === now?.identity.sessionId) {
        // Nothing is left, but the runtime still records this connection as having opened the
        // session (an ACP `session/load` of the shown session needs that to attach MCP servers).
        try {
          await deps.peer.openSession(target.id);
        } catch (error) {
          return failure(error);
        }
        // Without a view of the conversation its recorded text is shown, if it has any yet.
        if (!now.hasTranscript)
          await loadRecordedSession(deps.peer, deps.client, now.identity, target);
        return { ok: true, sessionId: target.id };
      }
      const left = leave();
      if ("refusal" in left) return left.refusal;
      try {
        const arrival = await arrived(await deps.peer.openSession(target.id, { whileIdle: true }));
        // A runtime that kept no view of the conversation still has its recorded text to show.
        if (deps.active()?.hasTranscript === true) return arrival;
        const loaded = await loadRecordedSession(deps.peer, deps.client, left.now.identity, target);
        return loaded.ok ? arrival : loaded;
      } catch (error) {
        return failure(error);
      }
    },
    async newSession({ leaveRunning = false } = {}) {
      const left = leave(leaveRunning);
      if ("refusal" in left) return left.refusal;
      try {
        return await arrived(
          await deps.peer.createSession(left.now.profileId, { whileIdle: !leaveRunning }),
        );
      } catch (error) {
        return failure(error);
      }
    },
    fork: {
      async fork({ messageId, name, excerptChars }) {
        const left = leave();
        if ("refusal" in left) return left.refusal;
        try {
          const forked = await deps.peer.forkSession({
            excerptChars,
            title: name,
            ...(messageId === undefined ? {} : { messageId }),
          });
          // Made already, it is opened while other windows work: one left behind would stay saved.
          const arrival = await arrived(await deps.peer.openSession(forked.sessionId));
          return arrival.ok ? { ...arrival, excerpt: forked.excerpt } : arrival;
        } catch (error) {
          return failure(error);
        }
      },
      links: () => deps.peer.listSessionForks(),
    },
    handoff: {
      summarize: (askId, request) =>
        sideOutcome(() => {
          const sessionId = deps.active()?.identity.sessionId;
          return sessionId === undefined
            ? Promise.reject(new Error("no session is open"))
            : deps.peer.summarizeHandoff(sessionId, askId, request);
        }),
      async start({ excerpt }) {
        const left = leave();
        if ("refusal" in left) return left.refusal;
        try {
          const linked = await deps.peer.linkHandoff({ excerpt });
          return await arrived(await deps.peer.openSession(linked.sessionId));
        } catch (error) {
          return failure(error);
        }
      },
    },
  };
}

/**
 * The peer for profile admin (a starter, an import, the editor's Activate), which selects profiles
 * too: the session shown and the one the runtime serves must not drift apart, so the screen
 * follows to the session the selected profile serves, as it does after a resume or a new session.
 * A private window gets a new session under another profile, never the one saved there.
 */
export function adoptingSelection<P extends RemoteProfilePeer>(
  peer: P,
  adopt: (opened: RemoteWorkspaceSnapshot) => Promise<void>,
  client: ClientStore,
  named?: Pick<NamedSession, "private" | "started">,
): P {
  return Object.assign(Object.create(peer) as P, {
    async selectProfile(id: string, options?: { whileIdle?: boolean }) {
      const before = named?.private === true ? (await peer.openWorkspace()).runtime : undefined;
      const fresh = before !== undefined && before.profile.id !== id;
      let arrival: RemoteWorkspaceSnapshot;
      let stale: StaleProfileReply | undefined;
      try {
        arrival = await (fresh ? peer.createSession(id, options) : peer.selectProfile(id, options));
      } catch (error) {
        if (!(error instanceof StaleProfileReply)) throw error;
        // A selection is never sent twice: the screen follows what the runtime holds now instead.
        stale = error;
        arrival = await reread(() => peer.openWorkspace());
      }
      const { sessionId } = arrival.runtime.projection.identity;
      if (fresh && sessionId !== before.projection.identity.sessionId) named?.started(sessionId);
      await adopt(arrival);
      client.switchSession(sessionId);
      if (stale !== undefined && arrival.runtime.profile.id !== id) throw stale;
      return arrival;
    },
    async deleteProfile(id: string) {
      const before = await reread(() => peer.openWorkspace());
      const arrival = await peer.deleteProfile(id);
      await adopt(arrival);
      const { sessionId } = arrival.runtime.projection.identity;
      if (sessionId !== before.runtime.projection.identity.sessionId)
        showReplacement(client, client.get().activeSessionId, sessionId, PROFILE_GONE);
      return arrival;
    },
  });
}

const PROFILE_GONE = "is under a profile that was deleted";

/** Reads what the runtime holds; `moved` says it put the window in another session, where the screen goes too. */
export const followingMoves =
  (client: ClientStore, served: () => string | undefined, resync: () => Promise<void>) =>
  async (moved: boolean): Promise<void> => {
    await resync();
    if (moved) showReplacement(client, client.get().activeSessionId, served(), PROFILE_GONE);
  };

/** The session now served, as the switch sees it; `running` says a run is active in it. */
export function activeSessionOf(
  now: RuntimeClientSnapshot | undefined,
  running: boolean,
): ActiveSession | undefined {
  return now === undefined
    ? undefined
    : {
        identity: now.projection.identity,
        profileId: now.profile.id,
        busy:
          running ||
          now.transcript.some((entry) => entry.tool === "shell" && entry.status === "running"),
        hasTranscript: now.transcript.length > 0,
      };
}

/** The peer whose selections (profile, new session, opened session, and fork copies) run through `exclusive`. */
export function exclusiveSelection<P extends RemoteProfilePeer>(
  peer: P,
  exclusive: <T>(selection: () => Promise<T>) => Promise<T>,
): P {
  return Object.assign(Object.create(peer) as P, {
    selectProfile: (id: string, options?: { whileIdle?: boolean }) =>
      exclusive(() => peer.selectProfile(id, options)),
    createSession: (profileId: string, options?: { whileIdle?: boolean }) =>
      exclusive(() => peer.createSession(profileId, options)),
    openSession: (sessionId: string, options?: { whileIdle?: boolean }) =>
      exclusive(() => peer.openSession(sessionId, options)),
    deleteProfile: (profileId: string) => exclusive(() => peer.deleteProfile(profileId)),
    saveDraftAsCopy: (profileId: string, name: string) =>
      exclusive(() => peer.saveDraftAsCopy(profileId, name)),
  });
}
