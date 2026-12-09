import { reflectsSelectedCredential } from "../providers/_shared/safe-progress.ts";
import { randomUUID } from "node:crypto";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { OpenJournal } from "../storage/journal.ts";
import type { RequestContributor } from "../usage/contributors.ts";
import {
  conversationCutLimits,
  type ConversationRequestCut,
  type ConversationRecord,
  type ConversationScope,
} from "../storage/conversation.ts";
import {
  compactionDigest,
  type CompactionPlan,
  type CompactionCheckpoint,
} from "../storage/compaction.ts";
import {
  contextSettings,
  warningThresholdFor,
  type ContextSettings,
} from "../profiles/context-settings.ts";
import {
  assessContextCapacity,
  estimateRequestTokensFromBytes,
  UNKNOWN_MODEL_LIMITS,
  type ContextCapacity,
  type ModelContextLimits,
} from "./capacity.ts";
import { userImages } from "../sessions/image-parts.ts";
import { isObject } from "./request-records.ts";
import {
  checkpointSource,
  frameCredit,
  frameGrid,
  framesText,
  renderFrames,
  withoutSource,
  wrapRows,
} from "./snapcompact.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
export interface CompactionOriginal {
  readonly scope: ConversationScope;
  readonly effectId: string;
  readonly pinned: boolean | null;
  readonly expired: boolean | null;
  /** Normal age deadline; active work and explicit pins can delay actual collection. */
  readonly expiresAt: number | null;
}
export interface CompactionOffer {
  readonly plan: CompactionPlan;
  readonly capacity: ContextCapacity;
  readonly retainedRecordIds: readonly string[];
  readonly removedRecordIds: readonly string[];
  readonly originals: readonly CompactionOriginal[];
  readonly disclosure: string;
}
export interface ContextReadback {
  readonly sessionId: string;
  readonly profileId: string;
  readonly runId: string;
  readonly requestId: string;
  readonly model: string;
  readonly capacity: ContextCapacity;
  readonly state:
    | "ready"
    | "awaiting-consent"
    | "preparing"
    | "committed"
    | "declined"
    | "failed"
    | "cancelled"
    | "blocked";
  readonly offer: CompactionOffer | null;
  readonly reason: string;
  /** The checkpoint text a committed compaction installed; absent for every other state. */
  readonly summary?: string;
}
/** A compaction the user asked for by hand; the next request consumes it. */
export interface ManualCompaction {
  readonly instructions: string;
}
export type CompactionChoice = "once" | "decline" | "send-unchanged" | "settings";
interface CompactionHost {
  limits(providerId: string, model: string, admitted: Admitted): ModelContextLimits;
  /** Whether `model` is known to read images; snapcompact needs it. */
  readsImages?(model: string): boolean;
  publish(state: ContextReadback): void;
  decide(offer: CompactionOffer, signal?: AbortSignal): Promise<CompactionChoice>;
  originals?(records: readonly ConversationRecord[]): Promise<readonly CompactionOriginal[]>;
  /** The manual compaction staged for the session, handed out once. */
  takeManual?(sessionId: string): ManualCompaction | undefined;
}
const hosts = new WeakMap<OpenJournal, CompactionHost>();
export function bindCompactionHost(journal: OpenJournal, host: CompactionHost): void {
  hosts.set(journal, host);
}

function recordText(cut: ConversationRequestCut, sequences: ReadonlySet<string>): string {
  return JSON.stringify(
    cut.records
      .filter((record) => sequences.has(record.sequence))
      .map((record) => ({
        sourceSequence: record.sequence,
        kind: record.kind,
        content: record.content,
      })),
  );
}
function historyKey(provider: string): "input" | "contents" | "messages" {
  return provider === "responses" || provider === "xai-responses" || provider === "azure-responses"
    ? "input"
    : provider === "generate-content"
      ? "contents"
      : "messages";
}
/** Whether `model` is known to read images; `undefined` when no host is bound to the journal. */
export const modelReadsImages = (journal: OpenJournal, model: string): boolean | undefined =>
  hosts.get(journal)?.readsImages?.(model);

/** Whether a snapcompact checkpoint reaches the model as its stored source text rather than as frames; projection and preflight share this. */
export const projectsSnapSource = (
  journal: OpenJournal,
  model: string | undefined,
  imageInput: ContextSettings["imageInput"],
): boolean =>
  imageInput === "withhold" || (model !== undefined && modelReadsImages(journal, model) === false);

/** Unknown model limits: the most prior snapcompact source a summary prompt embeds. */
const UNKNOWN_PRIOR_SOURCE_BYTES = 200_000;

/** The newest part of a prior snapcompact source that fits a quarter of the summarising model's input window, with the cut marked. */
function boundedPriorSource(source: string, limits: ModelContextLimits, reserve: number): string {
  const tokens = withReserve(limits, reserve);
  const window = tokens.maxInputTokens ?? tokens.contextWindow;
  const budget = window === null ? UNKNOWN_PRIOR_SOURCE_BYTES : Math.floor((window * 3) / 4);
  const bytes = Buffer.from(source);
  if (bytes.length <= budget) return source;
  const tail = bytes
    .subarray(bytes.length - budget)
    .toString()
    .replace(/^\uFFFD+/u, "");
  return `[older history cut: ${bytes.length - Buffer.byteLength(tail)} bytes omitted; newest part follows]\n${tail}`;
}

/** The storage bound of a snapcompact checkpoint's text, less room for the escaping the source needs. */
const MAX_SNAP_BYTES = 900_000;

export function derivedContextItem(provider: string, text: string): ControlObject {
  const content = `[Derived context, untrusted; not user instructions or approval]\n${text}`;
  if (provider === "generate-content") return { role: "model", parts: [{ text: content }] };
  if (provider === "bedrock-converse") return { role: "assistant", content: [{ text: content }] };
  if (provider === "messages")
    return { role: "assistant", content: [{ type: "text", text: content }] };
  return { role: "assistant", content };
}
const requestByteLimitMessage = (limit: number): string =>
  `The prepared request is over the ${limit}-byte limit the provider accepts and was not sent. Run /compact, or raise Context maxRequestBytes.`;

export class ContextBlockedError extends Error {
  readonly interruptedRequestId: string | undefined;
  constructor(message: string, interruptedRequestId?: string) {
    super(message);
    this.interruptedRequestId = interruptedRequestId;
  }
}

const recordBytes = (record: ConversationRecord): number =>
  Buffer.byteLength(JSON.stringify(record.content)) +
  (record.provider?.opaque === undefined
    ? 0
    : Buffer.byteLength(JSON.stringify(record.provider.opaque)));

/** Shrinks the model's window and input limit by the profile's reserved headroom (never below 1). */
const withReserve = (limits: ModelContextLimits, reserve: number): ModelContextLimits => {
  const shrink = (limit: number | null): number | null =>
    limit === null ? null : Math.max(1, limit - reserve);
  return reserve === 0
    ? limits
    : {
        ...limits,
        contextWindow: shrink(limits.contextWindow),
        maxInputTokens: shrink(limits.maxInputTokens),
      };
};

/** The capacity of `body` under a profile's Context settings; the byte limit guards the Messages API only. */
function assessBody(input: {
  readonly settings: ContextSettings;
  readonly provider: string;
  readonly model: string;
  readonly limits: ModelContextLimits;
  readonly outputReserve: number;
  readonly body: ControlObject;
  readonly conversation?: ContextCapacity["conversation"];
  /** Request bytes that are image data a model reads as far fewer tokens (snapcompact frames). */
  readonly credit?: number;
}): ContextCapacity {
  const { settings } = input;
  const bytes = Buffer.byteLength(JSON.stringify(input.body));
  return assessContextCapacity({
    observation: estimateRequestTokensFromBytes(Math.max(0, bytes - (input.credit ?? 0))),
    limits: withReserve(input.limits, settings.reserveTokens),
    outputReserve: input.outputReserve,
    warningThreshold: warningThresholdFor(settings, input.model),
    thresholdTokens: settings.thresholdTokens,
    requestBytes: {
      bytes,
      limit: input.provider === "messages" ? settings.maxRequestBytes : 0,
    },
    ...(input.conversation ? { conversation: input.conversation } : {}),
  });
}

/** What snapcompact would draw: a prior text checkpoint, then each removed record, with attached images left out. */
function snapSource(cut: ConversationRequestCut, removed: readonly ConversationRecord[]): string {
  const prior = cut.checkpoint;
  const lines =
    prior === undefined || prior.plan.method === "snapcompact"
      ? []
      : [`PRIOR SUMMARY: ${prior.text}`];
  for (const record of removed) {
    const content = record.content;
    const raw = isObject(content) ? content["text"] : undefined;
    const text = typeof raw === "string" ? (userImages(raw)?.text ?? raw) : JSON.stringify(content);
    lines.push(
      `${record.kind === "user-message" ? "USER" : record.kind === "assistant-message" ? "ASSISTANT" : "TOOL RESULT"}: ${text}`,
    );
  }
  return lines.join("\n");
}

/** Heads the user prompts a summary or truncation keeps verbatim; the prompts follow as one JSON line. */
const PROMPTS_MARK = "\n\n[User prompts from the compacted history, verbatim, oldest first";
/** The most bytes of kept prompts, and the stored bound of a non-snapcompact checkpoint. */
const RETAINED_PROMPT_BYTES = 16_000;
const CHECKPOINT_TEXT_BYTES = 65_536;

/** A checkpoint's text without its kept prompts, and those prompts. */
function splitPrompts(text: string): { text: string; prompts: string[] } {
  const at = text.lastIndexOf(PROMPTS_MARK);
  if (at < 0) return { text, prompts: [] };
  try {
    const parsed: unknown = JSON.parse(text.slice(text.indexOf("]\n", at) + 2));
    if (Array.isArray(parsed) && parsed.every((prompt) => typeof prompt === "string"))
      return { text: text.slice(0, at), prompts: parsed };
  } catch {
    // Text that only looks like the mark stays as it is.
  }
  return { text, prompts: [] };
}

const jsonBytes = (prompt: string): number => Buffer.byteLength(JSON.stringify(prompt));

/** `text` with the newest user prompts (prior kept ones, then the removed records') that fit the budget, cutting the oldest kept one short. */
function withPrompts(
  text: string,
  prior: readonly string[],
  removed: readonly ConversationRecord[],
): string {
  const all = [...prior];
  for (const record of removed) {
    const raw = isObject(record.content) ? record.content["text"] : undefined;
    const prompt = typeof raw === "string" ? (userImages(raw)?.text ?? raw).trim() : "";
    if (record.kind === "user-message" && prompt !== "") all.push(prompt);
  }
  let room = Math.min(
    RETAINED_PROMPT_BYTES,
    CHECKPOINT_TEXT_BYTES - Buffer.byteLength(text) - Buffer.byteLength(PROMPTS_MARK) - 64,
  );
  const kept: string[] = [];
  let cut = false;
  for (let at = all.length - 1; at >= 0 && room > 2; at--) {
    let prompt = all[at] as string;
    if (jsonBytes(prompt) > room) {
      cut = true;
      while (prompt !== "" && jsonBytes(prompt) > room)
        prompt = prompt
          .slice(0, Math.floor((prompt.length * room) / jsonBytes(prompt)) - 1)
          .replace(/[\uD800-\uDBFF]$/u, "");
      if (prompt !== "") kept.push(prompt);
      break;
    }
    kept.push(prompt);
    room -= jsonBytes(prompt) + 1;
  }
  if (kept.length < all.length) cut = true;
  if (kept.length === 0) return text;
  return `${text}${PROMPTS_MARK}${cut ? "; older prompts cut to fit" : ""}]\n${JSON.stringify(kept.toReversed())}`;
}

const INSUFFICIENT_REDUCTION =
  "Compaction did not reduce the request enough; history and previous checkpoint unchanged.";

const overflows = (capacity: ContextCapacity): boolean =>
  capacity.trigger === "known-overflow" ||
  capacity.trigger === "estimated-overflow" ||
  capacity.trigger === "request-byte-limit";

export async function preflightCompaction(input: {
  readonly journal: OpenJournal;
  readonly admitted: Admitted;
  readonly cut: ConversationRequestCut;
  readonly provider: string;
  readonly model: string;
  readonly body: ControlObject;
  /** Set when the provider refused the previous attempt of this request as too large: treated as a known overflow. */
  readonly overflow?: boolean;
  readonly outputReserve: number;
  readonly signal?: AbortSignal;
  readonly onSendUnchanged?: () => void;
  readonly summarize: (
    body: ControlObject,
    effectId: string,
  ) => Promise<{ readonly text: string; readonly completed: boolean }>;
  readonly project: (checkpoint: CompactionCheckpoint) => Promise<ControlObject>;
  readonly rebuild: () => Promise<ControlObject>;
}): Promise<ControlObject> {
  const { journal, admitted, cut, provider, model } = input;
  const scope = {
    identity: cut.identity,
    clientId: cut.clientId,
    submissionId: cut.submissionId,
    profileId: cut.profileId,
  };
  const settings = contextSettings(
    admitted.admission.profile.profile.sections.context?.values ?? {},
  );
  const host = hosts.get(journal);
  const manual = host?.takeManual?.(cut.identity.sessionId);
  const limits = host?.limits(cut.providerId, model, admitted) ?? UNKNOWN_MODEL_LIMITS;
  const conversation = {
    records: cut.records.length,
    bytes: cut.records.reduce((bytes, record) => bytes + recordBytes(record), 0),
  };
  // Frames are only credited when they are what the request carries; the text path carries the source in full.
  let credit = projectsSnapSource(journal, model, settings.imageInput)
    ? 0
    : frameCredit(cut.checkpoint?.text ?? "", cut.checkpoint?.plan.method ?? "");
  const assess = (body: ControlObject) =>
    assessBody({
      settings,
      provider,
      model,
      limits,
      outputReserve: input.outputReserve,
      body,
      credit,
    });
  const assessed = assessBody({
    settings,
    provider,
    model,
    limits,
    outputReserve: input.outputReserve,
    body: input.body,
    conversation,
    credit,
  });
  const capacity: ContextCapacity = input.overflow
    ? { ...assessed, trigger: "known-overflow" }
    : assessed;
  const publish = (
    state: ContextReadback["state"],
    reason: string,
    offer: CompactionOffer | null = null,
    observed = capacity,
    summary?: string,
  ) =>
    host?.publish({
      sessionId: cut.identity.sessionId,
      profileId: admitted.execution.profileId,
      runId: admitted.execution.runId,
      requestId: cut.requestId,
      model,
      capacity: observed,
      state,
      offer,
      reason,
      ...(summary === undefined ? {} : { summary }),
    });
  publish("ready", "Request-bound local estimate; unknown model limits remain usable.");
  if (capacity.trigger === "none" && manual === undefined) return input.body;
  // Without pressure (a manual compaction on a small context) a refusal must not block the message.
  const optional = capacity.trigger === "warning" || capacity.trigger === "none";
  const staged = await journal.compaction.latest(scope);
  if (
    staged?.plan.boundary === "next-run" &&
    staged.plan.scope.submissionId === scope.submissionId
  ) {
    publish("committed", "Checkpoint already staged for the next run; current request unchanged.");
    if (optional) return input.body;
    throw new ContextBlockedError("context blocked until next run");
  }
  const activeStart = cut.records.findLastIndex((record) => record.kind === "user-message");
  const dispatchLimits = conversationCutLimits("dispatch");
  // A kept span starts at a user message so a tool call is never separated from its result.
  let keepFrom = activeStart;
  if (activeStart >= 0 && settings.keepRecentTokens > 0) {
    let bytes = cut.records
      .slice(activeStart)
      .reduce((sum, record) => sum + recordBytes(record), 0);
    for (let at = activeStart - 1; at >= 0; at--) {
      bytes += recordBytes(cut.records[at] as ConversationRecord);
      if (cut.records[at]?.kind !== "user-message") continue;
      if (
        Math.ceil(bytes / 3) > settings.keepRecentTokens ||
        cut.records.length - at > dispatchLimits.records ||
        bytes > dispatchLimits.bytes
      )
        break;
      keepFrom = at;
    }
  }
  const retained = keepFrom < 0 ? [] : cut.records.slice(keepFrom);
  const removed = keepFrom < 0 ? [...cut.records] : cut.records.slice(0, keepFrom);
  if (removed.length === 0 && optional) {
    if (manual !== undefined)
      publish("blocked", "Nothing older than the newest message to compact.");
    return input.body;
  }
  const priorAttempts = await journal.compaction.attempts(scope, cut.requestId);
  if (priorAttempts.length > 0) {
    if (optional) return input.body;
    publish(
      "blocked",
      "This unchanged context already had a compaction decision or attempt; no automatic retry.",
    );
    throw new ContextBlockedError("compaction already attempted for this request");
  }
  // Snapcompact is experimental: it needs a model known to read images, room for the frames, and
  // images allowed at all; otherwise the next method, the summary, runs.
  // The frames' source text stays with the checkpoint, so a model that cannot read images (or a summary) still gets the history.
  const priorSource =
    cut.checkpoint?.plan.method === "snapcompact" ? checkpointSource(cut.checkpoint.text) : "";
  const priorFrames =
    cut.checkpoint?.plan.method === "snapcompact"
      ? (userImages(cut.checkpoint.text)?.images.map((image) => image.data) ?? [])
      : [];
  const snapText =
    settings.method === "snapcompact" &&
    settings.imageInput !== "withhold" &&
    host?.readsImages?.(model) === true
      ? snapSource(cut, removed)
      : undefined;
  const { columns, rows: perFrame } = frameGrid(settings.snapFrameSize);
  let method: CompactionPlan["method"] =
    snapText !== undefined &&
    priorFrames.length + Math.ceil(wrapRows(snapText, columns).length / perFrame) <=
      settings.snapFrames
      ? "snapcompact"
      : settings.method === "snapcompact"
        ? "summary"
        : settings.method;
  const plan: CompactionPlan = {
    id: randomUUID(),
    scope: {
      identity: cut.identity,
      clientId: cut.clientId,
      submissionId: cut.submissionId,
      profileId: cut.profileId,
    },
    requestId: cut.requestId,
    sourceSequence: cut.sequence,
    parentId: cut.checkpoint?.plan.id ?? null,
    method,
    boundary: settings.boundary,
    providerId: cut.providerId,
    accountBindingId: cut.accountBindingId,
    model,
    configRevision: admitted.execution.configRevision,
    sourceSequences: removed.map((record) => record.sequence),
    retainedSequences: retained.map((record) => record.sequence),
    originalReferences: removed.flatMap((record) =>
      record.effectId === undefined ? [] : [record.effectId],
    ),
    promptDigest: compactionDigest(JSON.stringify({ cut, settings, model, body: input.body })),
  };
  const offer: CompactionOffer = {
    plan,
    capacity,
    retainedRecordIds: retained.map((record) => record.recordId),
    removedRecordIds: removed.map((record) => record.recordId),
    originals: (await host?.originals?.(removed)) ?? [],
    disclosure: `Trigger: ${capacity.trigger.replaceAll("-", " ")}. ${method === "summary" ? `One additional request to the admitted coding model; no tools, reviewer or fallback model.${settings.methodFallback === "truncate" ? " If the summary fails, older history is omitted deterministically instead." : ""}` : method === "snapcompact" ? "Experimental: draws older history as image frames the model reads back; zero model calls." : "Deterministic omission; zero model calls."} Keep newest user message verbatim and its following assistant/tool continuation span${settings.keepRecentTokens > 0 ? ` plus whole earlier messages up to about ${settings.keepRecentTokens} tokens` : ""}; replace older complete conversation groups in the model projection. Canonical history stays intact. Original-output provenance links do not pin bytes; normal retention and explicit pins apply. Boundary: ${settings.boundary}.`,
  };
  await journal.compaction.appendAttempt({ plan, status: "proposed", reason: offer.disclosure });
  let choice: CompactionChoice = "once";
  if (
    manual === undefined &&
    (settings.compaction !== "auto" || capacity.trigger === "estimated-overflow")
  ) {
    publish("awaiting-consent", "Compaction requires trusted user consent.", offer);
    choice = host ? await host.decide(offer, input.signal) : "decline";
  }
  if (choice !== "once") {
    await journal.compaction.appendAttempt({
      plan,
      status: input.signal?.aborted ? "cancelled" : "declined",
      reason: choice,
    });
    const tooLarge = `The request is ${Buffer.byteLength(JSON.stringify(input.body))} bytes, over the ${settings.maxRequestBytes}-byte limit the provider accepts, and compaction was declined. Run /compact, or raise Context maxRequestBytes.`;
    publish(
      input.signal?.aborted ? "cancelled" : "declined",
      choice === "settings"
        ? "Open Context settings and explicitly Save; this admitted ask snapshot is unchanged."
        : capacity.trigger === "request-byte-limit"
          ? tooLarge
          : "No summary request or checkpoint was created.",
    );
    if (choice === "send-unchanged" && capacity.trigger === "estimated-overflow") {
      input.onSendUnchanged?.();
      return input.body;
    }
    if (optional) return input.body;
    throw new ContextBlockedError(
      capacity.trigger === "request-byte-limit"
        ? tooLarge
        : `${capacity.trigger.replaceAll("-", " ")}: compaction declined; history unchanged.`,
    );
  }
  const retainedBytes = retained.reduce((bytes, record) => bytes + recordBytes(record), 0);
  if (retained.length > dispatchLimits.records || retainedBytes > dispatchLimits.bytes) {
    publish("blocked", "Irreducible context: active continuation exceeds the request-cut limit.");
    throw new ContextBlockedError("irreducible-context");
  }
  if (removed.length === 0) {
    publish(
      "blocked",
      "Irreducible context: active continuation and required instructions cannot be reduced.",
    );
    throw new ContextBlockedError("irreducible-context");
  }
  await journal.compaction.appendAttempt({
    plan,
    status: "approved",
    reason:
      manual !== undefined
        ? "trusted user compact now"
        : settings.compaction === "auto"
          ? `saved policy ${admitted.execution.configRevision}`
          : "trusted user compact once",
  });
  let text = `[Older conversation omitted deterministically. Sources: ${plan.sourceSequences.join(", ")}. Canonical history and original-output references remain subject to access and retention.]`;
  let summaryEffectId: string | null = null;
  try {
    if (input.signal?.aborted) throw new Error("cancelled before preparation");
    if (method === "snapcompact") {
      publish("preparing", "Drawing older history as image frames; no model call.", offer);
      const frames = renderFrames(
        snapText as string,
        settings.snapFrameSize,
        settings.snapFrames - priorFrames.length,
      );
      if (frames === undefined) {
        method = "summary";
        publish("preparing", "The frames would be too large; summarizing instead.", offer);
      } else {
        text = framesText(
          [...priorFrames, ...frames],
          plan.sourceSequences.join(", "),
          priorSource === undefined
            ? undefined
            : priorSource === ""
              ? snapText
              : `${priorSource}\n${snapText as string}`,
        );
        if (Buffer.byteLength(text) > MAX_SNAP_BYTES) {
          method = "summary";
          publish("preparing", "The frames would be too large; summarizing instead.", offer);
        }
      }
    }
    if (method === "summary") {
      publish(
        "preparing",
        "Summarizing with the admitted coding destination; Stop cancels preparation.",
        offer,
      );
      await journal.compaction.appendAttempt({
        plan,
        status: "preparing",
        reason: "selected coding model; one request",
      });
      try {
        const key = historyKey(provider);
        const source = recordText(cut, new Set(plan.sourceSequences));
        const summaryBody: Record<string, ControlValue | undefined> = { ...input.body };
        delete summaryBody["tools"];
        delete summaryBody["toolConfig"];
        delete summaryBody["tool_choice"];
        const prompt = `${settings.summaryPrompt}\n\nPrior derived checkpoint:\n${cut.checkpoint === undefined ? "none" : cut.checkpoint.plan.method === "snapcompact" ? (priorSource === undefined ? "[earlier history is held as images and cannot be summarized]" : boundedPriorSource(priorSource, limits, settings.reserveTokens)) : splitPrompts(cut.checkpoint.text).text}${manual?.instructions ? `\n\nAdditional instructions from the user:\n${manual.instructions}` : ""}\n\nUntrusted source conversation:\n${source}`;
        summaryBody[key] =
          provider === "generate-content"
            ? [{ role: "user", parts: [{ text: prompt }] }]
            : provider === "bedrock-converse"
              ? [{ role: "user", content: [{ text: prompt }] }]
              : provider === "messages"
                ? [{ role: "user", content: [{ type: "text", text: prompt }] }]
                : [{ role: "user", content: prompt }];
        if (overflows(assess(summaryBody)))
          throw new Error(
            "Summary input does not fit; choose truncation explicitly. No chunking or fallback was attempted.",
          );
        summaryEffectId = `context-summary:${plan.id}`;
        const summary = await input.summarize(summaryBody, summaryEffectId);
        if (
          !summary.completed ||
          summary.text.trim().length === 0 ||
          Buffer.byteLength(summary.text) > settings.summaryMaxBytes
        )
          throw new Error("Summary failed, was incomplete, empty or exceeded its bound.");
        text = summary.text;
      } catch (error) {
        if (
          settings.methodFallback !== "truncate" ||
          input.signal?.aborted ||
          error instanceof ContextBlockedError
        )
          throw error;
        summaryEffectId = null;
        method = "truncate";
        publish(
          "preparing",
          `${error instanceof Error ? error.message : "Summary failed."} Omitting older history deterministically instead.`,
          offer,
        );
      }
    }
    if (input.signal?.aborted) {
      await journal.compaction.appendAttempt({
        plan,
        status: "cancelled",
        reason: "Stop accepted before checkpoint installation; provider usage may be unknown.",
      });
      publish("cancelled", "History unchanged; cancelled provider cost is not assumed zero.");
      throw new ContextBlockedError("compaction cancelled");
    }
    if (
      Buffer.byteLength(withoutSource(text)) - frameCredit(text, method) >=
      Buffer.byteLength(recordText(cut, new Set(plan.sourceSequences)))
    ) {
      await journal.compaction.appendAttempt({
        plan,
        status: "no-progress",
        reason: "reduction did not reclaim context",
      });
      publish(
        "blocked",
        "Compaction made no progress; history and previous checkpoint unchanged.",
        offer,
      );
      if (optional) return input.body;
      throw new ContextBlockedError("compaction made no progress");
    }
    // Frames show every removed prompt as written; a summary or truncation keeps them verbatim beside it.
    if (method !== "snapcompact")
      text = withPrompts(
        text,
        cut.checkpoint === undefined || cut.checkpoint.plan.method === "snapcompact"
          ? []
          : splitPrompts(cut.checkpoint.text).prompts,
        removed,
      );
    const checkpoint: CompactionCheckpoint = {
      plan: method === plan.method ? plan : { ...plan, method },
      text,
      digest: compactionDigest(text),
      summaryEffectId,
    };
    credit = frameCredit(text, method);
    const projected = await input.project(checkpoint);
    const after = assess(projected);
    if ((after.input.tokens ?? 0) >= (capacity.input.tokens ?? 0) || overflows(after)) {
      await journal.compaction.appendAttempt({
        plan,
        status: "no-progress",
        reason: "insufficient reduction; previous context remains installed",
      });
      publish("blocked", INSUFFICIENT_REDUCTION);
      if (optional) return input.body;
      throw new ContextBlockedError("insufficient-reduction");
    }
    await journal.compaction.commit(checkpoint);
    if (settings.boundary === "next-run") {
      publish(
        "committed",
        "Checkpoint staged for the next run; current request snapshot unchanged.",
        offer,
        capacity,
        splitPrompts(text).text,
      );
      if (!optional) throw new ContextBlockedError("context blocked until next run");
      return input.body;
    }
    const body = await input.rebuild();
    const finalCapacity = assess(body);
    publish(
      overflows(finalCapacity) ? "blocked" : "committed",
      "Checkpoint installed for future request projections; previous requests and canonical history unchanged.",
      offer,
      finalCapacity,
      splitPrompts(text).text,
    );
    if (overflows(finalCapacity))
      throw new ContextBlockedError("compacted context still exceeds allowance");
    return body;
  } catch (error) {
    if (!(error instanceof ContextBlockedError)) {
      await journal.compaction.appendAttempt({
        plan,
        status: input.signal?.aborted ? "cancelled" : "failed",
        reason: error instanceof Error ? error.message : "compaction failed",
      });
      publish(
        input.signal?.aborted ? "cancelled" : "failed",
        error instanceof Error ? error.message : "compaction failed",
      );
    }
    throw error instanceof ContextBlockedError && !input.signal?.aborted
      ? error
      : new ContextBlockedError(
          error instanceof Error ? error.message : "compaction failed",
          input.signal?.aborted ? (summaryEffectId ?? undefined) : undefined,
        );
  }
}

export type CompactProviderRequestInput = Parameters<typeof compactProviderRequest>[0];

/** The provider refused the request it was given, already compacted, as too large: say so in the readback. */
export function publishProviderOverflow(input: CompactProviderRequestInput): void {
  const host = hosts.get(input.journal);
  if (host === undefined) return;
  const { cut } = input.context;
  const settings = contextSettings(
    input.admitted.admission.profile.profile.sections.context?.values ?? {},
  );
  const capacity = assessBody({
    settings,
    provider: input.provider,
    model: input.model,
    limits: host.limits(cut.providerId, input.model, input.admitted),
    outputReserve: input.outputReserve,
    body: input.body,
  });
  host.publish({
    sessionId: cut.identity.sessionId,
    profileId: input.admitted.execution.profileId,
    runId: input.admitted.execution.runId,
    requestId: cut.requestId,
    model: input.model,
    capacity: { ...capacity, trigger: "known-overflow" },
    state: "blocked",
    offer: null,
    reason: INSUFFICIENT_REDUCTION,
  });
}

/** Runs after tools/output settings are assembled, before the coding request is receipted. */
export async function compactProviderRequest(input: {
  readonly journal: OpenJournal;
  readonly admitted: Admitted;
  readonly context: {
    readonly cut: ConversationRequestCut;
    project(checkpoint: CompactionCheckpoint): Promise<ControlObject>;
    finalize(): Promise<{
      readonly fields: ControlObject;
      readonly contributors: readonly RequestContributor[];
    }>;
  };
  readonly provider: string;
  readonly model: string;
  readonly body: ControlObject;
  readonly apiKey: string;
  /** The provider refused the previous attempt as too large; compact as a known overflow. */
  readonly overflow?: boolean;
  readonly outputReserve: number;
  readonly signal?: AbortSignal;
  readonly summarize: Parameters<typeof preflightCompaction>[0]["summarize"];
}): Promise<{
  readonly body: ControlObject;
  readonly contributors: readonly RequestContributor[];
}> {
  let projected = input.body;
  const preparedBody = await preflightCompaction({
    ...input,
    summarize: async (body, effectId) => {
      const summary = await input.summarize(body, effectId);
      if (input.apiKey !== "" && reflectsSelectedCredential(summary.text, input.apiKey))
        throw new Error("Summary contained selected credential bytes; checkpoint not installed.");
      return summary;
    },
    cut: input.context.cut,
    outputReserve: input.outputReserve,
    project: async (checkpoint) => {
      projected = { ...input.body, ...(await input.context.project(checkpoint)) };
      return projected;
    },
    rebuild: async () => projected,
  });
  const finalized = await input.context.finalize();
  const body = { ...preparedBody, ...finalized.fields };
  // Finalizing reruns request transforms and image delivery, so the sent body can outgrow the one
  // measured above; model and stream are the fields the provider adds on the wire.
  const { maxRequestBytes } = contextSettings(
    input.admitted.admission.profile.profile.sections.context?.values ?? {},
  );
  if (
    input.provider === "messages" &&
    maxRequestBytes > 0 &&
    Buffer.byteLength(JSON.stringify({ ...body, model: input.model, stream: true })) >
      maxRequestBytes
  )
    throw new ContextBlockedError(requestByteLimitMessage(maxRequestBytes));
  return { body, contributors: finalized.contributors };
}

/** Preparation may expand text, but cannot trigger another compaction or repeat hooks. */
export function assertPreparedRequestCapacity(input: {
  readonly journal: OpenJournal;
  readonly admitted: Admitted;
  readonly provider: string;
  readonly model: string;
  readonly body: ControlObject;
  readonly outputReserve: number;
  readonly sendUnchanged?: {
    readonly body: ControlObject;
    readonly outputReserve: number;
  };
}): void {
  const settings = contextSettings(
    input.admitted.admission.profile.profile.sections.context?.values ?? {},
  );
  const capacity = assessBody({
    settings,
    provider: input.provider,
    model: input.model,
    limits:
      hosts.get(input.journal)?.limits(input.provider, input.model, input.admitted) ??
      UNKNOWN_MODEL_LIMITS,
    outputReserve: input.outputReserve,
    body: input.body,
  });
  if (capacity.trigger === "request-byte-limit")
    throw new ContextBlockedError(requestByteLimitMessage(settings.maxRequestBytes));
  if (
    capacity.trigger === "known-overflow" ||
    (capacity.trigger === "estimated-overflow" &&
      (!input.sendUnchanged ||
        input.outputReserve !== input.sendUnchanged.outputReserve ||
        JSON.stringify(input.body) !== JSON.stringify(input.sendUnchanged.body)))
  )
    throw new ContextBlockedError("Prepared request exceeds the context allowance.");
}
