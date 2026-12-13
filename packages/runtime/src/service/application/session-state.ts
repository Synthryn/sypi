import { withSessionModel } from "../../sessions/session-state.ts";
import type { ExecutionIdentity } from "../../../../protocol/src/handshake-contract.ts";
import type { UsageProvider } from "../../usage/reported.ts";
import {
  INITIAL_REQUEST_ID,
  CONTINUATION_REQUEST_ID,
  LOOP_REQUEST_PREFIX as RESPONSES_REQUEST_PREFIX,
} from "../../agent/file-turn.ts";
import { LOOP_REQUEST_PREFIX as MESSAGES_REQUEST_PREFIX } from "../../agent/messages-file-turn.ts";
import { LOOP_REQUEST_PREFIX as GENERATE_REQUEST_PREFIX } from "../../agent/generate-content-file-turn.ts";
import { LOOP_REQUEST_PREFIX as BEDROCK_REQUEST_PREFIX } from "../../agent/bedrock-file-turn.ts";
import { LOOP_REQUEST_PREFIX as CHAT_REQUEST_PREFIX } from "../../agent/chat-completions-file-turn.ts";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { replayEventProjection } from "../../../../protocol/src/event-projection.ts";
import {
  type EventHistoryIdentity,
  type LifecycleEvent,
} from "../../../../protocol/src/event-contract.ts";
import { parseControlFrame } from "../../../../protocol/src/session-contract.ts";
import type { PrivateSavedSidebarRead } from "../../profiles/drafts/types.ts";
import type { openPrivateProfileCatalog } from "../../profiles/private-store.ts";
import type { ProfileDefinition } from "../../profiles/resolve.ts";
import type { Journal, JournalDiscoveryBatch } from "../../storage/journal.ts";
import type { SessionViewFailure, SessionViewStore } from "../../storage/session-views.ts";
import type { createClientSubmitHandler } from "../../sessions/client-submit.ts";
import {
  isRecord,
  digest,
  eventFrame,
  asJsonFrame,
  savedProjectionFrame,
  notify,
} from "./rpc-frames.ts";
import { HISTORY_ID, type SessionContext, CLIENT_ID } from "./runtime-state.ts";
import type {
  PrivateRuntimeProvider,
  PrivateRuntimeApproval,
  PrivateRuntimeSnapshot,
  PrivateRuntimeProfileSummary,
} from "./types.ts";
import { providerBindingFor, nextMessageDestination } from "./provider-binding.ts";
import { profileSummary } from "./profile-view.ts";
import { transcript } from "./transcript.ts";

export const pauseKey = (identity: EventHistoryIdentity) =>
  `${identity.runtimeId}\0${identity.historyId}\0${identity.sessionId}`;

export function classifyUsageRequest(
  effectId: string,
): { provider: UsageProvider; request: number } | undefined {
  if (effectId === INITIAL_REQUEST_ID) return { provider: "responses", request: 1 };
  if (effectId === CONTINUATION_REQUEST_ID) return { provider: "responses", request: 2 };
  const prefixes: readonly (readonly [string, UsageProvider])[] = [
    [RESPONSES_REQUEST_PREFIX, "responses"],
    [MESSAGES_REQUEST_PREFIX, "messages"],
    [GENERATE_REQUEST_PREFIX, "generate-content"],
    [BEDROCK_REQUEST_PREFIX, "bedrock-converse"],
    [CHAT_REQUEST_PREFIX, "chat-completions"],
  ];
  for (const [prefix, provider] of prefixes) {
    if (!effectId.startsWith(prefix)) continue;
    const suffix = effectId.slice(prefix.length);
    if (!/^[1-9]\d*__$/u.test(suffix)) return undefined;
    const request = Number(suffix.slice(0, -2));
    return Number.isSafeInteger(request) ? { provider, request } : undefined;
  }
  return undefined;
}

/** `sessionId` is a legacy session's profile id or a minted one; only the runtime and history ids come from the state directory. */
export function sessionIdentity(stateDirectory: string, sessionId: string): EventHistoryIdentity {
  return Object.freeze({
    runtimeId: `private-${digest(realpathSync(stateDirectory)).slice(0, 32)}`,
    historyId: HISTORY_ID,
    sessionId,
  });
}

/** The runtime and history ids every session of this state directory shares. */
export function historyScope(stateDirectory: string): { runtimeId: string; historyId: string } {
  const { runtimeId, historyId } = sessionIdentity(stateDirectory, "");
  return { runtimeId, historyId };
}

export function initialSession(
  stateDirectory: string,
  profile: ProfileDefinition,
  canSubmit: boolean,
  identity: EventHistoryIdentity = sessionIdentity(stateDirectory, profile.id),
  capturedExecution?: ExecutionIdentity,
): SessionContext {
  if (capturedExecution && capturedExecution.profileId !== profile.id)
    throw new Error("control execution profile mismatch");
  const execution =
    capturedExecution ??
    Object.freeze({
      profileId: profile.id,
      runId: randomUUID(),
      generation: randomUUID(),
      configRevision: `sha256:${digest(profile.revision)}`,
    });
  const readyId = `ready-${randomUUID()}`;
  const accepted: LifecycleEvent = {
    kind: "submission.accepted",
    submissionId: readyId,
    clientId: CLIENT_ID,
    disposition: "started",
    execution,
  };
  const first = canSubmit ? eventFrame(identity, "1", accepted) : undefined;
  const raw = {
    kind: "snapshot",
    version: { major: 1, minor: 0 },
    identity,
    cursor: canSubmit ? "1" : "0",
    state: {
      submissions: canSubmit
        ? [
            {
              clientId: CLIENT_ID,
              submissionId: readyId,
              disposition: "started",
              execution,
              terminal: null,
            },
          ]
        : [],
      completedStreams: [],
      waitingApprovals: [],
      runtime: canSubmit ? "active" : "quiescent",
    },
    recent: first ? [parseControlFrame(first).value] : [],
  };
  const snapshotFrame = asJsonFrame(raw);
  const replay = replayEventProjection(snapshotFrame, []);
  if (replay.status !== "applied") throw new Error("private runtime initial snapshot is invalid");
  return {
    profile,
    identity,
    snapshotFrame,
    execution,
    selectionExecution: execution,
    readyId,
    frames: [],
    projection: replay.projection,
    state: { version: 1 },
  };
}

export function appendEvent(
  session: SessionContext,
  event: LifecycleEvent,
  sendFrame?: (frame: Uint8Array) => boolean,
): boolean {
  const cursor = (BigInt(session.projection.cursor) + 1n).toString();
  const frame = eventFrame(session.identity, cursor, event);
  const nextFrames = [...session.frames, frame];
  const result = replayEventProjection(session.snapshotFrame, nextFrames);
  if (result.status !== "applied")
    throw new Error(`runtime lifecycle event rejected: ${result.reason}`);
  session.frames.push(frame);
  session.projection = result.projection;
  if (session.frames.length >= 48) {
    // Keep a small replay tail; the canonical view remains a snapshot, never a producer receipt.
    const nextSnapshot = savedProjectionFrame(session.identity, session.projection);
    const checked = replayEventProjection(nextSnapshot, []);
    if (checked.status !== "applied") throw new Error("runtime replay snapshot is invalid");
    session.frames.splice(0);
    session.projection = checked.projection;
    // The snapshot bytes are immutable per session context; rebase is only needed at cycle boundaries.
    session.snapshotFrame = nextSnapshot;
  }
  if (!sendFrame) return true;
  return notify(sendFrame, "runtime.session.event", { frame: new TextDecoder().decode(frame) });
}

/** The admission of the session's home profile, with the session's own model applied. */
export function admitForSession(
  catalog: ReturnType<typeof openPrivateProfileCatalog>,
  clientId: string,
  session: SessionContext,
) {
  const admission = catalog.admit(clientId, session.profile.id);
  return admission.status === "admitted"
    ? Object.freeze({
        ...admission,
        snapshot: Object.freeze({
          ...admission.snapshot,
          profile: withSessionModel(admission.snapshot.profile, session.state.model),
        }),
      })
    : admission;
}

export function makeSnapshotFor(
  session: SessionContext,
  catalog: ReturnType<typeof openPrivateProfileCatalog>,
  views: SessionViewStore,
  providers: readonly PrivateRuntimeProvider[],
  profileDraftClientId: string,
  workspaceDirectory: string,
  producer: PrivateSavedSidebarRead["producer"],
  pendingApproval?: PrivateRuntimeApproval,
  activeStop?: PrivateRuntimeSnapshot["activeStop"],
  recovery?: JournalDiscoveryBatch,
  assistantText?: ReadonlyMap<string, string>,
  userText?: ReadonlyMap<string, string>,
): PrivateRuntimeSnapshot {
  const persisted = views.loadSessionView(session.identity);
  const currentFrame = savedProjectionFrame(session.identity, session.projection);
  const admission = admitForSession(catalog, profileDraftClientId, session);
  const provider =
    admission.status === "admitted"
      ? providerBindingFor(admission.snapshot.profile, providers)
      : undefined;
  let savedSidebar: PrivateSavedSidebarRead = {
    producer,
    state: catalog.readSavedSidebar(session.profile.id),
  };
  if (Buffer.byteLength(JSON.stringify(savedSidebar), "utf8") > 16_384)
    savedSidebar = {
      producer,
      state: {
        profileId: session.profile.id,
        status: "unavailable",
        reason: "projection-too-large",
      },
    };
  let profiles: readonly PrivateRuntimeProfileSummary[];
  try {
    profiles = catalog.listProfiles().map(profileSummary);
  } catch {
    profiles = catalog.listKnownSavedProfiles().map(profileSummary);
    if (savedSidebar.state.status === "ready")
      savedSidebar = {
        producer,
        state: {
          profileId: session.profile.id,
          status: "unavailable",
          reason: "runtime-unavailable",
        },
      };
  }
  return {
    savedSidebar,
    frame: new TextDecoder().decode(currentFrame),
    profile: { id: session.profile.id, label: session.profile.displayName },
    session: {
      id: session.identity.sessionId,
      homeProfileId: session.profile.id,
      cwd: session.state.cwd ?? workspaceDirectory,
      ...(session.state.model === undefined ? {} : { model: session.state.model }),
    },
    profiles,
    transcript: transcript(
      session.profile.id,
      persisted,
      new Set(session.projection.submissions.map((submission) => submission.submissionId)),
      recovery,
      assistantText,
      userText,
    ),
    providerLabel:
      provider?.label ??
      (providers.length === 0 ? "No provider binding configured" : "Provider binding unavailable"),
    nextDestination: nextMessageDestination(
      catalog,
      profileDraftClientId,
      session.profile.id,
      providers,
      session.state.model,
    ),
    ...(pendingApproval === undefined ? {} : { pendingApproval }),
    ...(activeStop === undefined ? {} : { activeStop }),
  };
}

export function sameExecution(left: SessionContext["execution"], right: unknown): boolean {
  return (
    isRecord(right) &&
    left.profileId === right["profileId"] &&
    left.runId === right["runId"] &&
    left.generation === right["generation"] &&
    left.configRevision === right["configRevision"]
  );
}

export function sameHistoryIdentity(
  left: EventHistoryIdentity,
  right: EventHistoryIdentity,
): boolean {
  return (
    left.runtimeId === right.runtimeId &&
    left.historyId === right.historyId &&
    left.sessionId === right.sessionId
  );
}

export function executionOf(admitted: { readonly execution: SessionContext["execution"] }) {
  return Object.freeze({ ...admitted.execution });
}

export async function storeView(
  current: SessionContext,
  admitted: NonNullable<
    Awaited<ReturnType<ReturnType<typeof createClientSubmitHandler>>>["admitted"]
  >,
  status:
    | "completed"
    | "provider-failed"
    | "invalid-tool-batch"
    | "continuation-required"
    | "reconciliation-required"
    | "stopped"
    | "context-unavailable"
    | "context-overflow",
  text: string | undefined,
  currentJournal: Journal,
  viewStore: SessionViewStore,
  failure?: SessionViewFailure,
  detail?: string,
): Promise<boolean> {
  const { scope } = admitted.admission;
  const journalEntry = await currentJournal.readSubmission(scope);
  if (!journalEntry) return false;
  const unavailable = status === "context-unavailable" || status === "context-overflow";
  const savedStatus = unavailable ? "provider-failed" : status;
  const savedFailure = failure ?? (unavailable ? "context-unavailable" : undefined);
  return (
    viewStore.saveSessionView({
      identity: current.identity,
      clientId: scope.clientId,
      submissionId: scope.submissionId,
      profileId: admitted.admission.profileId,
      sequence: admitted.admission.sequence,
      status: savedStatus,
      ...(text === undefined ? {} : { text }),
      ...(savedFailure === undefined || savedStatus !== "provider-failed"
        ? {}
        : { failure: savedFailure }),
      ...(detail === undefined || savedStatus !== "provider-failed" ? {} : { detail }),
      journal: journalEntry,
    }) === "saved"
  );
}
