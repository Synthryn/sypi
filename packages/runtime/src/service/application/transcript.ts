import {
  MAX_JOURNAL_DISCOVERY_RESULTS,
  type ConversationScope,
  type JournalDiscoveryBatch,
} from "../../storage/journal.ts";
import { RECORD_LIMIT_REASONS } from "../../context/compaction-text.ts";
import { providerExplanation } from "../provider-failure.ts";
import {
  BLOCKED_SESSION_TITLE,
  INTERRUPTED_TURN_TITLE,
  OUTCOME_UNKNOWN_TITLE,
  REQUEST_REFUSED_TITLE,
  TURN_LIMIT_TITLE,
} from "../../../../protocol/src/blocked-session.ts";
import type { SavedSessionView, SavedMarker } from "../../storage/session-views.ts";
import type { PrivateRuntimeSnapshot } from "./types.ts";
import { MAX_HISTORY_TEXT, MAX_HISTORY_ENTRIES } from "./runtime-state.ts";

/** True when the request failed before any connection existed, so the provider never saw it. */
export function connectionNeverMade(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const code = (cause as { code?: unknown }).code;
    if (code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EAI_AGAIN") return true;
  }
  return false;
}

const FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  "no-model-bound":
    "No model is selected for this profile, so no request was sent. Open Settings → Models & accounts, choose your account, press Use, then Save the profile and retry.",
  "role-unavailable":
    "The vision model bound for this profile is not available (its account is signed out or no longer offers the model), so the images were not sent to another model. Choose a vision model again under Settings → Models, or unbind the role to use the profile's own model.",
  "provider-unauthorized":
    "The provider rejected the API key (HTTP 401/403). Check the key under Choose model → Provider login, then retry.",
  "provider-rate-limited":
    "The provider rate-limited the request (HTTP 429). Wait and retry, or check the account's limits.",
  "context-unavailable":
    "This session can't continue: its earlier messages could not be rebuilt into a request for the selected provider or account, so nothing was sent. Check the provider/account, or start a new session to carry on.",
  "provider-unreachable":
    "Could not connect to the provider (connection refused or network error). Nothing was sent. Check that the provider is running and its base URL, then retry.",
  "request-refused":
    "A plugin stopped this request, so nothing was sent. You can send the next message.",
  "internal-error":
    "SyPi hit an internal error, so this turn ended early. Nothing was replayed; check the workspace, then send the message again to retry.",
  interrupted:
    "SyPi stopped while this reply was arriving. What it did is not certain and nothing was replayed; check the workspace, then send the message again to retry.",
};

/** What a run that did not complete says for itself, in place of its raw status name. */
const STATUS_MESSAGES: Readonly<Record<string, string>> = {
  "reconciliation-required":
    "The reply was cut off, so what it did is not certain. Nothing was replayed; check the workspace, then send the message again to retry.",
  "continuation-required":
    'The turn reached its limit of model requests before it finished. Nothing was lost; send "continue" to carry on, or raise the limit in the profile\'s Context settings.',
  "invalid-tool-batch":
    "The model asked for tools in a way the runtime could not run, so nothing ran.",
};

/** A detail that is the whole message, not a reason behind a general one. */
const saysItself = (view: { failure?: string; detail?: string }): boolean =>
  view.failure === "request-refused" ||
  (view.failure === "context-unavailable" && RECORD_LIMIT_REASONS.has(view.detail ?? ""));
const withReason = (message: string, detail: string | undefined): string =>
  detail === undefined ? message : `${message}\nReason: ${detail}`;

/** Why a reply that did not finish ended, in the words shown to the person. */
function failureMessage(view: SavedSessionView): string {
  // An unserved model or an unaffordable reply: the provider's words say what to change.
  const explained =
    view.status === "provider-failed" && view.failure === undefined
      ? providerExplanation(view.detail)
      : undefined;
  if (explained !== undefined) return explained;
  const own = saysItself(view) ? view.detail : undefined;
  // A reply that broke off leaves only the model request open, which changed nothing.
  const broke = view.status === "provider-failed" && streamBroke(view.detail);
  const message =
    own ??
    (view.failure === undefined ? undefined : FAILURE_MESSAGES[view.failure]) ??
    (broke
      ? "The reply broke off before it finished."
      : view.effectStatus === "outcome-unknown"
        ? "Operation outcome unknown. No automatic replay was attempted."
        : view.status === "provider-failed"
          ? "Provider request failed or saved context was incompatible. Check the provider/account, or start a new session before retrying."
          : (STATUS_MESSAGES[view.status] ?? view.status));
  return withReason(message, own === undefined ? view.detail : undefined);
}

const streamBroke = (detail: string | undefined): boolean =>
  /^(?:connection lost|protocol error:|provider error:)/u.test(detail ?? "");

/** The entry's text; `reason` when that text is what had arrived before the reply failed. */
function shown(
  view: SavedSessionView,
  journaled: string | undefined,
): { readonly content: string; readonly reason?: string } {
  if (view.status === "continuation-required")
    return {
      content: [view.text, STATUS_MESSAGES["continuation-required"]].filter(Boolean).join("\n\n"),
    };
  if (view.status === "stopped" && !view.text) return { content: "Stopped before any reply" };
  const said = (view.text ?? journaled)?.slice(0, MAX_HISTORY_TEXT);
  if (said === undefined) return { content: failureMessage(view) };
  return view.status === "completed" || view.status === "stopped"
    ? { content: said }
    : { content: said, reason: failureMessage(view) };
}

export function assistantDisplayKey(scope: ConversationScope): string {
  return JSON.stringify([
    scope.identity.runtimeId,
    scope.identity.historyId,
    scope.identity.sessionId,
    scope.clientId,
    scope.submissionId,
    scope.profileId,
  ]);
}

export function visibleTranscriptEntries(
  profileId: string,
  views: readonly SavedSessionView[],
  currentSubmissionIds: ReadonlySet<string>,
  recovery?: JournalDiscoveryBatch,
  assistantText?: ReadonlyMap<string, string>,
) {
  const savedSubmissionIds = new Set(views.map((view) => view.submissionId));
  const entries: {
    readonly sequence: string;
    readonly submissionId: string;
    readonly scope: ConversationScope;
    readonly entry: PrivateRuntimeSnapshot["transcript"][number];
    readonly view?: SavedSessionView;
  }[] = views.map((view) => ({
    view,
    scope: view,
    sequence: view.sequence,
    submissionId: view.submissionId,
    entry: {
      id: `assistant-${view.submissionId}`,
      ...(assistantText?.has(assistantDisplayKey(view)) ? { canonicalMessage: true as const } : {}),
      kind: "assistant" as const,
      status:
        view.status === "completed"
          ? ("completed" as const)
          : view.status === "stopped"
            ? ("cancelled" as const)
            : ("failed" as const),
      title:
        view.status === "completed" || view.status === "stopped"
          ? "assistant"
          : view.failure === "context-unavailable"
            ? BLOCKED_SESSION_TITLE
            : view.failure === "interrupted"
              ? INTERRUPTED_TURN_TITLE
              : view.failure === "request-refused"
                ? REQUEST_REFUSED_TITLE
                : view.status === "continuation-required"
                  ? TURN_LIMIT_TITLE
                  : view.effectStatus === "outcome-unknown"
                    ? OUTCOME_UNKNOWN_TITLE
                    : "saved run status",
      ...shown(view, assistantText?.get(assistantDisplayKey(view))),
    },
  }));
  for (const submission of recovery?.submissions ?? []) {
    if (
      savedSubmissionIds.has(submission.scope.submissionId) ||
      currentSubmissionIds.has(submission.scope.submissionId)
    ) {
      continue;
    }
    entries.push({
      sequence: submission.admissionSequence,
      submissionId: submission.scope.submissionId,
      scope: { ...submission.scope, profileId },
      entry: {
        // The reply's own name, so it joins what a client already drew of the turn.
        id: `assistant-${submission.scope.submissionId}`,
        kind: "assistant" as const,
        status: "failed" as const,
        title: INTERRUPTED_TURN_TITLE,
        content:
          "No terminal view was saved for this submission. Its final result is unknown; external effects may already have occurred. No automatic replay was attempted.",
      },
    });
  }
  entries.sort((left, right) => {
    const leftSequence = BigInt(left.sequence);
    const rightSequence = BigInt(right.sequence);
    if (leftSequence !== rightSequence) return leftSequence < rightSequence ? -1 : 1;
    return left.submissionId < right.submissionId
      ? -1
      : left.submissionId > right.submissionId
        ? 1
        : 0;
  });
  return entries.slice(-(MAX_HISTORY_ENTRIES - (recovery?.truncated ? 1 : 0)));
}

export function transcript(
  profileId: string,
  views: readonly SavedSessionView[],
  currentSubmissionIds: ReadonlySet<string>,
  recovery?: JournalDiscoveryBatch,
  assistantText?: ReadonlyMap<string, string>,
  userText?: ReadonlyMap<string, string>,
): PrivateRuntimeSnapshot["transcript"] {
  const visible = visibleTranscriptEntries(
    profileId,
    views,
    currentSubmissionIds,
    recovery,
    assistantText,
  ).flatMap(({ scope, entry }) => {
    const content = userText?.get(assistantDisplayKey(scope));
    return content === undefined
      ? [entry]
      : [
          {
            id: `user-${scope.submissionId}`,
            canonicalMessage: true as const,
            kind: "user" as const,
            status: "completed" as const,
            title: "you",
            content,
          },
          entry,
        ];
  });
  if (!recovery?.truncated) return visible.slice(-MAX_HISTORY_ENTRIES);
  return [
    ...visible,
    {
      id: "journal-recovery-limit",
      kind: "assistant" as const,
      status: "failed" as const,
      title: "recovery limit",
      content: `Only the latest ${MAX_JOURNAL_DISCOVERY_RESULTS} journal submissions were checked for missing terminal views; older submissions may not appear here.`,
    },
  ].slice(-MAX_HISTORY_ENTRIES);
}

/** Markers read just before the message of the request that compacted (or the reply a continuation led to); unplaced ones end the list. */
export function withCompactionMarkers(
  conversation: PrivateRuntimeSnapshot["transcript"],
  markers: readonly SavedMarker[],
): PrivateRuntimeSnapshot["transcript"] {
  const result = [...conversation];
  for (const marker of markers) {
    const entry: PrivateRuntimeSnapshot["transcript"][number] = {
      id: marker.id,
      kind: "system",
      status: "completed",
      title: marker.title ?? "compaction",
      content: marker.summary.slice(0, MAX_HISTORY_TEXT),
      replaced: marker.replaced,
    };
    const places = [`user-${marker.submissionId}`, `assistant-${marker.submissionId}`];
    const at = (marker.title === "continuation" ? places.toReversed() : places)
      .map((id) => result.findIndex((item) => item.id === id))
      .find((index) => index >= 0);
    result.splice(at ?? result.length, 0, entry);
  }
  return result;
}
