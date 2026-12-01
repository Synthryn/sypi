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
import {
  isDisplayableProviderModelIdentifier,
  type PrivateNextDestination,
} from "../../../../protocol/src/provider-destination.ts";
import { parseControlFrame } from "../../../../protocol/src/session-contract.ts";
import type { ProfileDraftCatalog } from "../../profiles/drafts.ts";
import type { PrivateSavedSidebarRead } from "../../profiles/drafts/types.ts";
import type { openPrivateProfileCatalog } from "../../profiles/private-store.ts";
import type { ProfileDefinition } from "../../profiles/resolve.ts";
import type { Journal, JournalDiscoveryBatch } from "../../storage/journal.ts";
import type { SessionViewFailure, SessionViewStore } from "../../storage/session-views.ts";
import type { createClientSubmitHandler } from "../../sessions/client-submit.ts";
import type { GenerateContentSelection } from "../../providers/_dialects/generate-content.ts";
import type { MessagesSelection } from "../../providers/_dialects/messages.ts";
import type { BedrockConverseSelection } from "../../providers/amazon-bedrock/converse.ts";
import type { ResponsesSelection } from "../../providers/_dialects/responses.ts";
import type {
  ChatCompletionsOptions,
  ChatCompletionsSelection,
} from "../../providers/_dialects/chat-completions-request.ts";
import {
  isRecord,
  exactKeys,
  identifier,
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
} from "../application.ts";
import { providerBindingFor } from "./provider-binding.ts";
import { profileSummary } from "./profile-view.ts";
import { transcript } from "./transcript.ts";

type RuntimePeerSelection =
  | { readonly provider: "responses"; readonly selection: ResponsesSelection }
  | {
      readonly provider: "messages";
      readonly selection: MessagesSelection;
      readonly maxOutputTokens: number;
    }
  | {
      readonly provider: "generate-content";
      readonly selection: GenerateContentSelection;
      readonly maxOutputTokens: number;
    }
  | {
      readonly provider: "bedrock-converse";
      readonly selection: BedrockConverseSelection;
      readonly maxOutputTokens: number;
    }
  | ({
      readonly provider: "chat-completions";
      readonly selection: ChatCompletionsSelection;
    } & ChatCompletionsOptions);

export const pauseKey = (identity: EventHistoryIdentity) =>
  `${identity.runtimeId}\0${identity.historyId}\0${identity.sessionId}`;

export function isHistoryIdentity(value: unknown): value is EventHistoryIdentity {
  return (
    isRecord(value) &&
    exactKeys(value, ["runtimeId", "historyId", "sessionId"]) &&
    identifier(value["runtimeId"]) &&
    identifier(value["historyId"]) &&
    identifier(value["sessionId"])
  );
}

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

export function sessionIdentity(stateDirectory: string, profileId: string): EventHistoryIdentity {
  return Object.freeze({
    runtimeId: `private-${digest(realpathSync(stateDirectory)).slice(0, 32)}`,
    historyId: HISTORY_ID,
    sessionId: profileId,
  });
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

export function makeSnapshotFor(
  session: SessionContext,
  catalog: ReturnType<typeof openPrivateProfileCatalog>,
  views: SessionViewStore,
  providers: readonly PrivateRuntimeProvider[],
  profileDraftClientId: string,
  producer: PrivateSavedSidebarRead["producer"],
  pendingApproval?: PrivateRuntimeApproval,
  activeStop?: PrivateRuntimeSnapshot["activeStop"],
  recovery?: JournalDiscoveryBatch,
  assistantText?: ReadonlyMap<string, string>,
  userText?: ReadonlyMap<string, string>,
): PrivateRuntimeSnapshot {
  const persisted = views.loadSessionView(session.identity);
  const currentFrame = savedProjectionFrame(session.identity, session.projection);
  const admission = catalog.admit(profileDraftClientId, session.profile.id);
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

export function selectionFor(
  provider: PrivateRuntimeProvider | undefined,
): RuntimePeerSelection | undefined {
  if (!provider) return undefined;
  switch (provider.kind) {
    case "messages":
      return {
        provider: "messages",
        selection: provider.selection,
        maxOutputTokens: provider.maxOutputTokens,
      };
    case "generate-content":
      return {
        provider: "generate-content",
        selection: provider.selection,
        maxOutputTokens: provider.maxOutputTokens,
      };
    case "bedrock-converse":
      return {
        provider: "bedrock-converse",
        selection: provider.selection,
        maxOutputTokens: provider.maxOutputTokens,
      };
    case "chat-completions":
      return {
        provider: "chat-completions",
        selection: provider.selection,
        service: provider.service ?? "openai",
        ...(provider.local === undefined ? {} : { local: provider.local }),
        ...(provider.thinking === undefined ? {} : { thinking: provider.thinking }),
        ...(provider.cerebras === undefined ? {} : { cerebras: provider.cerebras }),
        ...(provider.groq === undefined ? {} : { groq: provider.groq }),
        ...(provider.fireworks === undefined ? {} : { fireworks: provider.fireworks }),
        ...(provider.openrouter === undefined ? {} : { openrouter: provider.openrouter }),
        ...(provider.venice === undefined ? {} : { venice: provider.venice }),
        ...(provider.coreweave === undefined ? {} : { coreweave: provider.coreweave }),
        ...(provider.novita === undefined ? {} : { novita: provider.novita }),
        ...(provider.moonshot === undefined ? {} : { moonshot: provider.moonshot }),
      };
    default:
      return { provider: "responses", selection: provider.selection };
  }
}

export function nextMessageDestination(
  catalog: ProfileDraftCatalog,
  clientId: string,
  profileId: string,
  providers: readonly PrivateRuntimeProvider[],
): PrivateNextDestination {
  const unavailable = (): PrivateNextDestination => ({ profileId, status: "unavailable" });
  const admission = catalog.admit(clientId, profileId);
  if (admission.status !== "admitted") return unavailable();
  const provider = providerBindingFor(admission.snapshot.profile, providers);
  const selection = selectionFor(provider);
  if (!selection) return unavailable();
  const model = selection.selection.model;
  if (!isDisplayableProviderModelIdentifier(model)) return { profileId, status: "unknown" };
  return {
    profileId,
    status: "configured",
    family: selection.provider,
    model,
  };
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
    | "context-unavailable",
  text: string | undefined,
  currentJournal: Journal,
  viewStore: SessionViewStore,
  failure?: SessionViewFailure,
  detail?: string,
): Promise<boolean> {
  const { scope } = admitted.admission;
  const journalEntry = await currentJournal.readSubmission(scope);
  if (!journalEntry) return false;
  const savedStatus = status === "context-unavailable" ? "provider-failed" : status;
  const savedFailure =
    failure ?? (status === "context-unavailable" ? "context-unavailable" : undefined);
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
