import { RequestCutLimitError } from "./journal/validators.ts";
import type { CompactionCheckpoint } from "./compaction.ts";
import { parseControlFrame, type ControlValue } from "../../../protocol/src/session-contract.ts";
import type { JournalScope } from "./journal/types.ts";

const MAX_IDENTIFIER_LENGTH = 256;
const MAX_RECORD_BYTES = 1_048_576;
const MAX_CUT_RECORDS = 128;
const MAX_CUT_BYTES = 4 * 1_048_576;
const MAX_PLANNING_RECORDS = 1024;
const MAX_PLANNING_BYTES = 32 * 1_048_576;

export class UnboundedValueError extends TypeError {}

/** Preparation may inspect more history; only ordinary cuts may be dispatched. */
export function conversationCutLimits(requestId: string): { records: number; bytes: number } {
  return requestId.startsWith("context-plan:")
    ? { records: MAX_PLANNING_RECORDS, bytes: MAX_PLANNING_BYTES }
    : { records: MAX_CUT_RECORDS, bytes: MAX_CUT_BYTES };
}

export type ConversationRecordKind = "user-message" | "assistant-message" | "tool-result";

export interface ConversationScope extends JournalScope {
  readonly profileId: string;
}

interface ConversationProviderBinding {
  /** Stable provider identity, not a credential or key. */
  readonly providerId: string;
  /** Stable account-binding identity, not credential bytes. */
  readonly accountBindingId: string;
}

export interface ConversationRecordInput extends ConversationScope {
  readonly recordId: string;
  readonly kind: ConversationRecordKind;
  /** Tool-call identity; a no-effect policy refusal may retain it without a journal receipt. */
  readonly effectId?: string;
  readonly content: ControlValue;
  readonly provider?: ConversationProviderBinding & {
    /** Provider-returned history only; authentication material is never accepted here. */
    readonly opaque?: ControlValue;
  };
}

export interface ConversationRecord extends ConversationRecordInput {
  readonly sequence: string;
}

export interface ConversationRequestCutInput
  extends ConversationScope, ConversationProviderBinding {
  readonly requestId: string;
  /** The model this request goes to; a checkpoint holding another model's provider items is then not applied. */
  readonly model?: string;
}

export interface ConversationRequestCut extends ConversationRequestCutInput {
  /** Store-local high-water mark; records are the exact membership captured at this point. */
  readonly sequence: string;
  readonly records: readonly ConversationRecord[];
  readonly checkpoint?: CompactionCheckpoint;
}

/** Stands where an imported record's account binding was: a pack never carries an account. */
export const IMPORTED_BINDING = "imported-pack";

/**
 * What a tool call's card showed, kept with an imported tool result (in its provider-state slot,
 * which no provider reads under {@link IMPORTED_BINDING}) so the copy draws as the source did
 * without an effect receipt that anything could replay.
 */
export interface ToolCard {
  readonly status: "completed" | "failed" | "cancelled" | "unknown";
  readonly content: string;
  /** `content` is the runtime's own line for a call whose output it has not. */
  readonly noResult?: true;
  readonly tool?: string;
  readonly input?: string;
  readonly exitCode?: number;
  /** How long the call ran. */
  readonly durationMs?: number;
}

const CARD_STATUSES = new Set(["completed", "failed", "cancelled", "unknown"]);

/** `value` as a tool card, or undefined when it is not exactly one. */
export function decodeToolCard(value: unknown): ToolCard | undefined {
  if (
    !exactKeys(
      value,
      ["status", "content"],
      ["tool", "input", "exitCode", "durationMs", "noResult"],
    ) ||
    (value["noResult"] !== undefined && value["noResult"] !== true) ||
    !CARD_STATUSES.has(value["status"] as string) ||
    typeof value["content"] !== "string" ||
    (value["tool"] !== undefined && typeof value["tool"] !== "string") ||
    (value["input"] !== undefined && typeof value["input"] !== "string") ||
    (value["exitCode"] !== undefined && !Number.isSafeInteger(value["exitCode"])) ||
    (value["durationMs"] !== undefined &&
      !(Number.isSafeInteger(value["durationMs"]) && (value["durationMs"] as number) >= 0))
  )
    return undefined;
  return value as unknown as ToolCard;
}

/** What a transcript shows of a submission's rounds, in the order they were recorded. */
export type ConversationSegment =
  | { readonly sequence: string; readonly kind: "assistant-message"; readonly text: string }
  | {
      readonly sequence: string;
      readonly kind: "tool-result";
      readonly effectId: string;
      /** An imported call's card: the call itself never ran here. */
      readonly card?: ToolCard;
    };

/**
 * The settled effect a turn records when a tool result echoed the credential. A turn that holds it is
 * never closed, neither live nor at the next start.
 */
export const CREDENTIAL_ECHO_EFFECT = "__sypi_credential_echo__";

/** The most records one submission's segment read returns (the latest ones), bounding what a transcript carries. */
export const conversationSegmentLimit = 512;

export interface ConversationStore {
  readLatestAssistantText(scope: ConversationScope): Promise<string | undefined>;
  /** The round text and tool results of a submission, oldest first, so a transcript can interleave them. */
  readSegments(scope: ConversationScope): Promise<readonly ConversationSegment[]>;
  appendRecord(input: ConversationRecordInput): Promise<ConversationRecord>;
  /**
   * `interruptedEffectId` names a stopped model request allowed to remain outcome-unknown;
   * `acceptUnknown` closes a finished turn whatever its effects' outcomes are.
   */
  completeSubmission(
    scope: ConversationScope,
    interruptedEffectId?: string,
    acceptUnknown?: boolean,
  ): Promise<boolean>;
  captureRequestCut(input: ConversationRequestCutInput): Promise<ConversationRequestCut>;
  readRequestCut(
    scope: ConversationScope,
    requestId: string,
  ): Promise<ConversationRequestCut | undefined>;
}

export interface StoredConversationRecord {
  readonly scope: ConversationScope;
  readonly recordId: string;
  readonly kind: ConversationRecordKind;
  readonly effectId: string | null;
  readonly sequence: string;
  readonly contentJson: string;
  readonly providerId: string | null;
  readonly accountBindingId: string | null;
  readonly opaqueJson: string | null;
}

export interface StoredConversationCut {
  readonly scope: ConversationScope;
  readonly requestId: string;
  readonly providerId: string;
  readonly accountBindingId: string;
  readonly sequence: string;
  readonly recordSequences: readonly string[];
  readonly records: readonly StoredConversationRecord[];
  readonly checkpoint?: CompactionCheckpoint;
}

export interface ConversationWrite {
  readonly scope: ConversationScope;
  readonly recordId: string;
  readonly kind: ConversationRecordKind;
  readonly effectId: string | null;
  readonly contentJson: string;
  readonly providerId: string | null;
  readonly accountBindingId: string | null;
  readonly opaqueJson: string | null;
}

export interface ConversationCutRequest {
  readonly scope: ConversationScope;
  readonly requestId: string;
  readonly providerId: string;
  readonly accountBindingId: string;
  readonly model?: string;
}

function identifier(value: unknown, label: string): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    value.includes("\0")
  ) {
    throw new TypeError(
      `${label} must be a non-empty identifier up to ${MAX_IDENTIFIER_LENGTH} characters`,
    );
  }
}

function exactKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  const allowed = new Set([...required, ...optional]);
  return (
    required.every((key) => Object.hasOwn(value, key)) && keys.every((key) => allowed.has(key))
  );
}

export function prepareConversationScope(scope: unknown): ConversationScope {
  if (
    !exactKeys(scope, ["identity", "clientId", "submissionId", "profileId"]) ||
    !exactKeys(scope["identity"], ["runtimeId", "historyId", "sessionId"])
  ) {
    throw new TypeError("conversation scope is invalid");
  }
  const identity = scope["identity"];
  identifier(identity["runtimeId"], "runtime id");
  identifier(identity["historyId"], "history id");
  identifier(identity["sessionId"], "session id");
  identifier(scope["clientId"], "client id");
  identifier(scope["profileId"], "profile id");
  identifier(scope["submissionId"], "submission id");
  return {
    identity: {
      runtimeId: identity["runtimeId"],
      historyId: identity["historyId"],
      sessionId: identity["sessionId"],
    },
    clientId: scope["clientId"],
    profileId: scope["profileId"],
    submissionId: scope["submissionId"],
  };
}

function encodeValue(value: ControlValue, label: string): string {
  let source: string | undefined;
  try {
    source = JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "number" && !Number.isFinite(item)) {
        throw new TypeError("non-finite number");
      }
      return item;
    });
  } catch {
    throw new TypeError(`${label} must be JSON-compatible`);
  }
  if (source === undefined) throw new TypeError(`${label} must be JSON-compatible`);
  let parsed;
  try {
    parsed = parseControlFrame(new TextEncoder().encode(`${source}\n`));
  } catch {
    throw new UnboundedValueError(`${label} must be a bounded JSON value`);
  }
  return parsed.logicalIdentity;
}

export function prepareConversationWrite(input: ConversationRecordInput): ConversationWrite {
  if (
    !exactKeys(
      input,
      ["identity", "clientId", "submissionId", "profileId", "recordId", "kind", "content"],
      ["provider", "effectId"],
    )
  ) {
    throw new TypeError("conversation record has unsupported fields");
  }
  const scope = prepareConversationScope({
    identity: input.identity,
    clientId: input.clientId,
    profileId: input.profileId,
    submissionId: input.submissionId,
  });
  identifier(input.recordId, "conversation record id");
  if (!(["user-message", "assistant-message", "tool-result"] as const).includes(input.kind)) {
    throw new TypeError("conversation record kind is invalid");
  }

  if (input.kind === "tool-result") {
    identifier(input.effectId, "tool result effect id");
  } else if (input.effectId !== undefined) {
    throw new TypeError("only tool-result records may identify a tool call");
  }

  let providerId: string | null = null;
  let accountBindingId: string | null = null;
  let opaqueJson: string | null = null;
  if (input.provider !== undefined) {
    if (!exactKeys(input.provider, ["providerId", "accountBindingId"], ["opaque"])) {
      throw new TypeError("conversation provider binding is invalid");
    }
    identifier(input.provider.providerId, "provider id");
    identifier(input.provider.accountBindingId, "provider account binding id");
    providerId = input.provider.providerId;
    accountBindingId = input.provider.accountBindingId;
    if (input.provider.opaque !== undefined)
      opaqueJson = encodeValue(input.provider.opaque, "opaque provider history");
  }
  if (input.kind === "user-message" && input.provider !== undefined) {
    throw new TypeError("user conversation records cannot contain provider data");
  }
  if (input.kind === "assistant-message" && input.provider === undefined) {
    throw new TypeError("assistant conversation records require provider/account provenance");
  }

  const contentJson = encodeValue(input.content, "conversation content");
  const totalBytes =
    Buffer.byteLength(contentJson) + (opaqueJson === null ? 0 : Buffer.byteLength(opaqueJson));
  if (totalBytes > MAX_RECORD_BYTES)
    throw new RangeError("conversation record exceeds its byte limit");
  // Validate the complete persisted record too, including identity and provenance overhead.
  const combined = JSON.stringify({
    identity: scope.identity,
    clientId: scope.clientId,
    profileId: scope.profileId,
    submissionId: scope.submissionId,
    recordId: input.recordId,
    kind: input.kind,
    effectId: input.effectId ?? null,
    content: JSON.parse(contentJson),
    providerId,
    accountBindingId,
    opaque: opaqueJson === null ? null : JSON.parse(opaqueJson),
  });
  if (Buffer.byteLength(combined) > MAX_RECORD_BYTES) {
    throw new RangeError("conversation record exceeds its byte limit");
  }
  return {
    scope,
    recordId: input.recordId,
    kind: input.kind,
    effectId: input.effectId ?? null,
    contentJson,
    providerId,
    accountBindingId,
    opaqueJson,
  };
}

export function prepareConversationCut(input: ConversationRequestCutInput): ConversationCutRequest {
  if (
    !exactKeys(
      input,
      [
        "identity",
        "clientId",
        "submissionId",
        "profileId",
        "requestId",
        "providerId",
        "accountBindingId",
      ],
      ["model"],
    )
  ) {
    throw new TypeError("conversation request cut has unsupported fields");
  }
  const scope = prepareConversationScope({
    identity: input.identity,
    clientId: input.clientId,
    profileId: input.profileId,
    submissionId: input.submissionId,
  });
  identifier(input.requestId, "conversation request id");
  identifier(input.providerId, "provider id");
  identifier(input.accountBindingId, "provider account binding id");
  if (input.model !== undefined) identifier(input.model, "model");
  return {
    scope,
    requestId: input.requestId,
    providerId: input.providerId,
    accountBindingId: input.accountBindingId,
    ...(input.model === undefined ? {} : { model: input.model }),
  };
}

export function prepareConversationCutRead(
  input: ConversationScope & { readonly requestId: string },
): {
  readonly scope: ConversationScope;
  readonly requestId: string;
} {
  if (!exactKeys(input, ["identity", "clientId", "submissionId", "profileId", "requestId"])) {
    throw new TypeError("conversation request cut identity is invalid");
  }
  const scope = prepareConversationScope({
    identity: input.identity,
    clientId: input.clientId,
    profileId: input.profileId,
    submissionId: input.submissionId,
  });
  identifier(input.requestId, "conversation request id");
  return { scope, requestId: input.requestId };
}

export function decodeAssistantText(contentJson: string): string {
  if (typeof contentJson !== "string" || Buffer.byteLength(contentJson) > MAX_RECORD_BYTES) {
    throw new Error("stored assistant display text exceeds its bound");
  }
  const content = parseStoredValue(contentJson, "assistant display text");
  if (!exactKeys(content, ["text"]) || typeof content["text"] !== "string") {
    throw new Error("stored assistant display text is invalid");
  }
  return content["text"];
}

export function decodeConversationRecord(record: StoredConversationRecord): ConversationRecord {
  if ((record.providerId === null) !== (record.accountBindingId === null)) {
    throw new Error("stored conversation provider provenance is incomplete");
  }
  const content = parseStoredValue(record.contentJson, "conversation content");
  const provider =
    record.providerId === null || record.accountBindingId === null
      ? undefined
      : {
          providerId: record.providerId,
          accountBindingId: record.accountBindingId,
          ...(record.opaqueJson === null
            ? {}
            : { opaque: parseStoredValue(record.opaqueJson, "opaque provider history") }),
        };
  return freezeTree({
    ...record.scope,
    recordId: record.recordId,
    kind: record.kind,
    ...(record.effectId === null ? {} : { effectId: record.effectId }),
    sequence: record.sequence,
    content,
    ...(provider === undefined ? {} : { provider }),
  });
}

/** What a tool call and its result said, as text any provider can read. */
function toolResultText(content: unknown): string {
  // A read image's bytes are not text; the note that it was read stays.
  const shown = !isPlainObject(content)
    ? content
    : content["operation"] === "read-image"
      ? Object.fromEntries(Object.entries(content).filter(([key]) => key !== "data"))
      : content["operation"] === "read-pdf" && Array.isArray(content["images"])
        ? {
            ...content,
            images: content["images"].map((image: unknown) =>
              isPlainObject(image)
                ? Object.fromEntries(Object.entries(image).filter(([key]) => key !== "data"))
                : image,
            ),
          }
        : content;
  return `[tool result] ${JSON.stringify(shown)}`;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const imported = (record: ConversationRecord): boolean =>
  record.kind !== "user-message" && record.provider?.accountBindingId === IMPORTED_BINDING;

/**
 * An imported turn's tool calls belong to an account this runtime never had, so a request sees
 * each run of its rounds as one assistant message (the words, then each result as text) that
 * any provider can continue from. The stored records, and so the transcript, keep every round.
 */
function foldImported(records: readonly ConversationRecord[]): readonly ConversationRecord[] {
  if (!records.some((record) => record.kind === "tool-result" && imported(record))) return records;
  const folded: ConversationRecord[] = [];
  let run: ConversationRecord[] = [];
  const flush = (): void => {
    const first = run[0];
    if (first?.provider !== undefined) {
      const text = run
        .map((record) =>
          record.kind === "tool-result"
            ? toolResultText(record.content)
            : isPlainObject(record.content) && typeof record.content["text"] === "string"
              ? record.content["text"]
              : "",
        )
        .filter((part) => part !== "")
        .join("\n\n");
      folded.push(
        freezeTree({
          identity: first.identity,
          clientId: first.clientId,
          submissionId: first.submissionId,
          profileId: first.profileId,
          recordId: first.recordId,
          kind: "assistant-message",
          sequence: first.sequence,
          content: { text },
          provider: {
            providerId: first.provider.providerId,
            accountBindingId: IMPORTED_BINDING,
          },
        }),
      );
    }
    run = [];
  };
  for (const record of records) {
    if (imported(record) && (run.length === 0 || run[0]?.submissionId === record.submissionId))
      run.push(record);
    else {
      flush();
      if (imported(record)) run.push(record);
      else folded.push(record);
    }
  }
  flush();
  return folded;
}

export function decodeConversationCut(cut: StoredConversationCut): ConversationRequestCut {
  const limits = conversationCutLimits(cut.requestId);
  if (cut.records.length !== cut.recordSequences.length || cut.records.length > limits.records) {
    throw new Error("stored conversation request cut is incomplete");
  }
  const records = foldImported(cut.records.map(decodeConversationRecord));
  let bytes = 0;
  for (const record of cut.records) {
    bytes += Buffer.byteLength(record.contentJson);
    if (record.opaqueJson !== null) bytes += Buffer.byteLength(record.opaqueJson);
  }
  if (bytes > limits.bytes)
    throw new RequestCutLimitError("stored conversation request cut exceeds its byte limit");
  return freezeTree({
    ...cut.scope,
    requestId: cut.requestId,
    providerId: cut.providerId,
    accountBindingId: cut.accountBindingId,
    sequence: cut.sequence,
    records: Object.freeze(records),
    ...(cut.checkpoint === undefined ? {} : { checkpoint: cut.checkpoint }),
  });
}

function parseStoredValue(source: string, label: string): ControlValue {
  try {
    return parseControlFrame(new TextEncoder().encode(`${source}\n`)).value;
  } catch {
    throw new Error(`stored ${label} is invalid`);
  }
}

export function freezeTree<T>(value: T, seen = new Set<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) freezeTree(child, seen);
  return Object.freeze(value);
}

export const conversationLimits = Object.freeze({
  maxRecordBytes: MAX_RECORD_BYTES,
  maxCutRecords: MAX_CUT_RECORDS,
  maxCutBytes: MAX_CUT_BYTES,
});
