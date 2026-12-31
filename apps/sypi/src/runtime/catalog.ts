import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import {
  DEFAULT_SESSION_CATALOG_QUERY,
  type SessionCatalogRow,
  setAsideNotice,
} from "../../../../packages/protocol/src/session-catalog.ts";
import type { ContextReadback } from "../../../../packages/runtime/src/context/compaction.ts";
import {
  failure,
  type ControlResult,
  type ContextView,
  type LibraryControl,
  type LibrarySession,
  type Measured,
  type RuntimeControl,
} from "./control.ts";
import type { ContextControl } from "./context-control.ts";
import { packControl } from "./pack-control.ts";
import { recordedControl } from "./recorded.ts";
import { summarizeUsage } from "./usage.ts";

/** The runtime's context readback reduced to what the surfaces show, certainty included. */
export function contextViewOf(state: ContextReadback): ContextView {
  const { input, limits, inputAllowance, ratio } = state.capacity;
  const window: Measured =
    inputAllowance === null
      ? { value: null, certainty: "unavailable", source: limits.source }
      : { value: inputAllowance, certainty: "known", source: limits.source };
  return {
    phase: state.state,
    ratio,
    trigger: state.capacity.trigger,
    reason: state.reason,
    requestId: state.requestId,
    ...(state.state === "awaiting-consent" && state.offer !== null
      ? { planId: state.offer.plan.id }
      : {}),
    summary: state.summary,
    replaced: state.offer?.plan.sourceSequences.length,
    input: {
      value: input.tokens,
      certainty: input.status === "unknown" ? "unavailable" : input.status,
      source: input.source,
    },
    window,
  };
}

const sessionOf = (
  row: SessionCatalogRow,
  profileExists: (profileId: string) => boolean,
): LibrarySession => ({
  id: row.identity.sessionId,
  title: row.metadata.title,
  pinned: row.metadata.pinned,
  archived: row.metadata.archived,
  profileId: row.profileId,
  ...(row.profileId !== null && !profileExists(row.profileId)
    ? { profileDeleted: true as const }
    : {}),
  sequence: row.admissionSequence,
  revision: row.metadata.revision,
  recovery: row.recovery,
  messages: row.messages,
  ...(row.workspace === null ? {} : { workspace: row.workspace }),
  // It records no home; a session from before those were recorded carries its profile's id.
  ...(row.startedAt === null && row.profileId !== null && row.profileId !== row.identity.sessionId
    ? { helper: true as const }
    : {}),
  ...(row.private === undefined ? {} : { private: row.private }),
  ...(row.startedAt === null ? {} : { updatedAt: row.startedAt }),
});

/** The session catalogue over the peer; `undefined` when the peer has none. */
export function libraryControl(
  peer: RemoteProfilePeer,
  resume: LibraryControl["resume"],
  snapshot: () => RuntimeClientSnapshot | undefined,
): RuntimeControl["library"] {
  const profileExists = (profileId: string): boolean =>
    peer.listProfiles().some((profile) => profile.id === profileId);
  const pageSessionCatalog = peer.pageSessionCatalog?.bind(peer);
  const updateSessionMetadata = peer.updateSessionMetadata?.bind(peer);
  const deleteSession = peer.deleteSession?.bind(peer);
  const leftPrivate = peer.countLeftPrivateSessions?.bind(peer);
  if (pageSessionCatalog === undefined || updateSessionMetadata === undefined) return undefined;
  return {
    ...(resume === undefined ? {} : { resume }),
    ...(leftPrivate === undefined ? {} : { leftPrivate }),
    profileId: () => snapshot()?.profile.id,
    recorded: recordedControl(peer, () => snapshot()?.projection.identity),
    pack: packControl(peer, () => process.cwd()),
    async list() {
      const query = { ...DEFAULT_SESSION_CATALOG_QUERY, view: "all" as const };
      const sessions: LibrarySession[] = [];
      let cursor: string | undefined;
      do {
        const page = await pageSessionCatalog(query, cursor);
        sessions.push(...page.sessions.map((row) => sessionOf(row, profileExists)));
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
      return sessions;
    },
    ...(deleteSession === undefined
      ? {}
      : {
          async remove(session) {
            try {
              const result = await deleteSession(session.id);
              if (result.status === "refused") return { ok: false, reason: result.reason };
              if (result.status === "not-found") return { ok: true, missing: true };
              if (result.setAside === undefined) return { ok: true };
              return {
                ok: true,
                note: `Deleted. ${setAsideNotice(result.setAside)}`,
              };
            } catch (error) {
              return failure(error);
            }
          },
        }),
    async update(session, change) {
      try {
        const result = await updateSessionMetadata(session.id, session.revision, {
          title: change.title === undefined ? session.title : change.title,
          pinned: change.pinned ?? session.pinned,
          archived: change.archived ?? session.archived,
        });
        if (result.status === "not-found") return { ok: false, reason: "the session is gone" };
        if (result.status === "conflict") {
          return { ok: false, reason: "the session changed elsewhere; reload the library" };
        }
        const { title, pinned, archived, revision } = result.metadata;
        return { ok: true, session: { ...session, title, pinned, archived, revision } };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

/** Context blocks and clearing for the active session; `undefined` when the peer cannot. */
export function contextControls(
  peer: RemoteProfilePeer,
  sessionId: () => string | undefined,
): ContextControl {
  const blocks = peer.getContextBlocks?.bind(peer);
  const drop = peer.dropContext?.bind(peer);
  if (blocks === undefined || drop === undefined) return {};
  const dropped = async (turnId?: string): Promise<ControlResult> => {
    try {
      const result = await drop(turnId);
      return result.ok ? { ok: true } : { ok: false, reason: result.reason };
    } catch (error) {
      return failure(error);
    }
  };
  return {
    clearContext: () => dropped(),
    contextBlocks: { list: () => blocks(), drop: (turnId) => dropped(turnId) },
    pruneContext: (request, dryRun) => {
      const session = sessionId();
      if (session === undefined) return Promise.reject(new Error("no session is open"));
      return peer.pruneContext(session, request, { dryRun });
    },
  };
}

/** Usage totals of the session `sessionId()` names; `undefined` when the peer cannot read them. */
export function usageControl(
  peer: RemoteProfilePeer,
  sessionId: () => string | undefined,
): RuntimeControl["usage"] {
  const getSavedSessionRequests = peer.getSavedSessionRequests?.bind(peer);
  if (getSavedSessionRequests === undefined) return undefined;
  return async () => {
    const session = sessionId();
    if (session === undefined) return undefined;
    const saved = await getSavedSessionRequests(session);
    const readbacks = await Promise.all(
      saved.requests.map((request) => peer.getSessionUsage(session, request.submissionId)),
    );
    return summarizeUsage(readbacks, saved.truncated);
  };
}
