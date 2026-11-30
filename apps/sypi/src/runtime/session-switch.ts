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
  fork: ForkControl;
  handoff: HandoffControl;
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
    fork: {
      async fork({ messageId, name, excerptChars }) {
        const left = leave();
        if ("refusal" in left) return left.refusal;
        try {
          const copy = await deps.peer.saveDraftAsCopy(left.now.profileId, name);
          if (copy.status === "conflict") {
            return { ok: false, reason: "the profile changed elsewhere; try again" };
          }
          if (copy.status === "invalid") return { ok: false, reason: copy.error };
          const target = copy.profile.id;
          let forked;
          try {
            forked = await deps.peer.forkSession({
              targetProfileId: target,
              excerptChars,
              title: name,
              ...(messageId === undefined ? {} : { messageId }),
            });
          } catch (error) {
            // No history was copied, so the profile made for it has nothing to keep.
            await deps.peer.deleteProfile(target).catch(() => undefined);
            return failure(error);
          }
          const arrival = await arrived(await deps.peer.selectProfile(target, { whileIdle: true }));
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
          const profileId = deps.active()?.profileId;
          return profileId === undefined
            ? Promise.reject(new Error("no profile is open"))
            : deps.peer.summarizeHandoff(profileId, askId, request);
        }),
      async start({ name, excerpt }) {
        const left = leave();
        if ("refusal" in left) return left.refusal;
        try {
          const copy = await deps.peer.saveDraftAsCopy(left.now.profileId, name);
          if (copy.status === "conflict") {
            return { ok: false, reason: "the profile changed elsewhere; try again" };
          }
          if (copy.status === "invalid") return { ok: false, reason: copy.error };
          const target = copy.profile.id;
          try {
            await deps.peer.linkHandoff({ targetProfileId: target, excerpt });
          } catch (error) {
            // The session was never linked, so the profile made for it has nothing to keep.
            await deps.peer.deleteProfile(target).catch(() => undefined);
            return failure(error);
          }
          return await arrived(await deps.peer.selectProfile(target, { whileIdle: true }));
        } catch (error) {
          return failure(error);
        }
      },
    },
  };
}

/**
 * The peer for profile admin (a starter, an import, the editor's Activate), which selects profiles
 * too: the session shown and the one the runtime serves must not drift apart.
 */
export function adoptingSelection<P extends RemoteProfilePeer>(
  peer: P,
  adopt: (opened: RemoteWorkspaceSnapshot) => Promise<void>,
): P {
  return Object.assign(Object.create(peer) as P, {
    async selectProfile(id: string, options?: { whileIdle?: boolean }) {
      const arrival = await peer.selectProfile(id, options);
      await adopt(arrival);
      return arrival;
    },
  });
}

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

/** The peer whose selections (and the copy a new session starts from) run through `exclusive`. */
export function exclusiveSelection<P extends RemoteProfilePeer>(
  peer: P,
  exclusive: <T>(selection: () => Promise<T>) => Promise<T>,
): P {
  return Object.assign(Object.create(peer) as P, {
    selectProfile: (id: string, options?: { whileIdle?: boolean }) =>
      exclusive(() => peer.selectProfile(id, options)),
    saveDraftAsCopy: (profileId: string, name: string) =>
      exclusive(() => peer.saveDraftAsCopy(profileId, name)),
  });
}
