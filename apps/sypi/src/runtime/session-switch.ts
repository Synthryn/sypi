import type {
  RemoteProfilePeer,
  RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { ClientStore } from "../state/client-store.ts";
import { failure, type LibrarySession, type SessionSwitch } from "./control.ts";
import { loadRecordedSession } from "./recorded.ts";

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
 * The runtime serves one session per connection and a session is the profile it runs under, so
 * switching selects that profile: the composer then continues the session, in-flight work of the
 * one left keeps its own snapshot, and nothing is replayed. A busy session is never left behind;
 * the user stops it first.
 */
export function sessionSwitching(deps: SessionSwitchDeps): {
  resume: (target: Pick<LibrarySession, "id" | "title">) => Promise<SessionSwitch>;
  newSession: (name: string) => Promise<SessionSwitch>;
} {
  const leave = (): { readonly now: ActiveSession } | { readonly refusal: Refusal } => {
    const now = deps.active();
    if (now === undefined) return { refusal: { ok: false, reason: "no session is open" } };
    if (now.busy) {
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
      const left = leave();
      if ("refusal" in left) return left.refusal;
      if (target.id === left.now.identity.sessionId) return { ok: true, sessionId: target.id };
      try {
        const arrival = await arrived(
          await deps.peer.selectProfile(target.id, { whileIdle: true }),
        );
        // A runtime that kept no view of the conversation still has its recorded text to show.
        if (deps.active()?.hasTranscript === true) return arrival;
        const loaded = await loadRecordedSession(deps.peer, deps.client, left.now.identity, target);
        return loaded.ok ? arrival : loaded;
      } catch (error) {
        return failure(error);
      }
    },
    async newSession(name) {
      const left = leave();
      if ("refusal" in left) return left.refusal;
      try {
        const copy = await deps.peer.saveDraftAsCopy(left.now.profileId, name);
        if (copy.status === "conflict") {
          return { ok: false, reason: "the profile changed elsewhere; try again" };
        }
        if (copy.status === "invalid") return { ok: false, reason: copy.error };
        return await arrived(await deps.peer.selectProfile(copy.profile.id, { whileIdle: true }));
      } catch (error) {
        return failure(error);
      }
    },
  };
}
