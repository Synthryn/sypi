import type { ConversationFork, ConversationForkInput } from "./conversation-fork.ts";
import type { SessionForkLink as ForkLink } from "../../../protocol/src/session-fork.ts";
import type { HistoryPosition, HistoryRead } from "../sessions/history-page.ts";
import {
  SESSION_CATALOG_PAGE_SIZE,
  catalogRecord,
  catalogSequence,
  compareSessionCatalogRows,
  parseSessionCatalogRow,
  parseSessionMetadata,
  type SessionMetadata,
  parseSessionMetadataResult,
  prepareSessionCatalogQuery,
  prepareSessionMetadataValues,
  sessionTitleKey,
  type SessionCatalogPage,
  type SessionCatalogQuery,
  type SessionMetadataResult,
  type SessionMetadataValues,
} from "../../../protocol/src/session-catalog.ts";
import { readSessionCatalogCursor, signSessionCatalogCursor } from "./session-catalog.ts";
import type { ChildWorkStore } from "./child-work.ts";
import type { CompactionStore, CompactionCheckpoint, CompactionAttempt } from "./compaction.ts";
import type { GrantStore, AuthoritySnapshot, ConsentReceipt } from "../permissions/grants.ts";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Worker } from "node:worker_threads";
import { isAbsolute, resolve } from "node:path";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import {
  parseControlFrame,
  type ControlValue,
  type ParsedControlFrame,
} from "../../../protocol/src/session-contract.ts";
import * as journalWorkerModule from "./journal-worker.ts";
import {
  filterIdentifier,
  filterRecord,
  prepareSessionFilter,
  parseFilteredSessionRows,
  signSessionFilterCursor,
  readSessionFilterCursor,
  type SessionFilter,
  type FilteredSessionPage,
} from "./session-filter-pages.ts";
import {
  parseConversationAdmissions,
  type ConversationAdmissionPage,
} from "./conversation-admissions.ts";
import {
  conversationTextLimits,
  parseConversationTextParts,
  type ConversationTextPage,
} from "./conversation-text.ts";
import {
  isConversationSearchQuery,
  parseConversationSearchHits,
  type ConversationSearchHit,
  type ConversationSearchPage,
} from "./conversation-search.ts";
import {
  parseJournalSubmissionPageRows,
  type JournalSubmissionPageRow,
} from "./journal-submission-pages.ts";
import {
  decodeConversationCut,
  decodeConversationRecord,
  prepareConversationCut,
  prepareConversationCutRead,
  prepareConversationScope,
  prepareConversationWrite,
  type ConversationRecord,
  type ConversationRecordInput,
  type ConversationRequestCut,
  type ConversationRequestCutInput,
  type ConversationScope,
  type ConversationSegment,
  type ConversationStore,
  type StoredConversationCut,
  type StoredConversationRecord,
} from "./conversation.ts";
import type {
  AdmissionMetadata,
  RecordedSessionSummary,
  ConversationCompletion,
  JournalDiscoveryBatch,
  JournalDiscoverySubmission,
  JournalBuild,
  JournalCommand,
  JournalEffect,
  JournalMessage,
  JournalRequest,
  JournalScope,
  JournalSessionDiscoveryScope,
  JournalSessionDiscoveryBatch,
  JournalSubmission,
  JournalTransition,
  EffectOutcome,
  JournalEnqueue,
  JournalQueueReceipt,
  JournalQueueState,
  JournalApprovalReceipt,
  JournalFrozenSelection,
} from "./journal-worker.ts";

// Keep worker source in the selected input closure; its main-thread branch is inert.
void journalWorkerModule;

export type {
  ConversationRecord,
  ConversationRecordInput,
  ConversationRequestCut,
  ConversationRequestCutInput,
  ConversationScope,
  ConversationStore,
  EffectOutcome,
  JournalBuild,
  JournalDiscoveryBatch,
  JournalDiscoverySubmission,
  JournalEffect,
  JournalScope,
  JournalSubmission,
  JournalEnqueue,
  JournalQueueReceipt,
  JournalQueueState,
  JournalApprovalReceipt,
  JournalFrozenSelection,
};

export const MAX_JOURNAL_DISCOVERY_RESULTS = journalWorkerModule.MAX_JOURNAL_DISCOVERY_RESULTS;

export interface Journal {
  readonly build: JournalBuild;
  admit(input: {
    readonly scope: JournalScope;
    readonly payload: ControlValue;
    readonly enqueue?: JournalEnqueue;
  }): Promise<JournalTransition>;
  /** Records a boundary only; it does not authorize or execute the described operation. */
  recordIntent(
    scope: JournalScope,
    effectId: string,
    operation: ControlValue,
  ): Promise<JournalTransition>;
  recordResult(
    scope: JournalScope,
    effectId: string,
    outcome: EffectOutcome,
  ): Promise<JournalTransition>;
  readSubmission(scope: JournalScope): Promise<JournalSubmission | undefined>;
  discoverSubmissions(
    identity: EventHistoryIdentity,
    clientId: string | null,
  ): Promise<JournalDiscoveryBatch>;
  lastSequence(): Promise<string>;
  /**
   * Rejects on a missing close ACK even if forced termination succeeds.
   * Appends a termination failure only when that bounded cleanup also fails.
   * Repeated calls return the same settled outcome.
   */
  close(): Promise<void>;
}

export interface OpenJournal extends Journal {
  readonly conversation: ConversationStore;
  readonly compaction: CompactionStore;
  readonly children: ChildWorkStore;
}

/** Private durable queue authority; ordinary conversation consumers need only OpenJournal. */
export interface QueueJournal extends OpenJournal {
  /** Admission-ordered, bounded enumeration across all clients and profile definitions. */
  pageQueue(
    scope: Pick<EventHistoryIdentity, "runtimeId" | "historyId">,
    afterSequence?: string,
  ): Promise<{
    readonly receipts: readonly JournalQueueReceipt[];
    readonly nextSequence: string | undefined;
  }>;
  readQueue(scope: JournalScope): Promise<JournalQueueReceipt | undefined>;
  readApprovals(scope: JournalScope): Promise<readonly JournalApprovalReceipt[]>;
  transitionQueue(input: {
    readonly scope: JournalScope;
    readonly expectedVersion: string;
    readonly state: JournalQueueState;
    /** True only after the runtime revalidates the frozen selection and current authority. */
    readonly revalidated?: boolean;
  }): Promise<JournalQueueReceipt>;
  resolveApproval(input: {
    readonly scope: JournalScope;
    readonly approvalId: string;
    readonly target: ControlValue;
    readonly decision: JournalApprovalReceipt["decision"];
  }): Promise<JournalApprovalReceipt>;
}

interface JournalSubmissionPage {
  readonly submissions: readonly JournalDiscoverySubmission[];
  readonly cursor: string;
  readonly nextCursor: string | undefined;
}

export class JournalConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JournalConflictError";
  }
}

// A healthy worker acknowledges close as soon as queued work drains; only a wedged one reaches
// these bounds, so they are generous enough that host load never fails a live close.
const CLOSE_ACK_TIMEOUT_MS = 5_000;
const WORKER_EXIT_TIMEOUT_MS = 5_000;
const WORKER_TERMINATION_TIMEOUT_MS = 1500;

function bounded<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function checkedScope(scope: JournalScope): JournalScope {
  const fields = [
    scope.identity.runtimeId,
    scope.identity.historyId,
    scope.identity.sessionId,
    scope.clientId,
    scope.submissionId,
  ];
  if (
    fields.some((value) => typeof value !== "string" || value.length === 0 || value.length > 256)
  ) {
    throw new TypeError("journal identity fields must be non-empty strings up to 256 characters");
  }
  return scope;
}

function journalPayload(value: ControlValue): ParsedControlFrame {
  let json: string | undefined;
  try {
    json = JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "number" && !Number.isFinite(item)) {
        throw new TypeError("journal payload numbers must be finite");
      }
      return item;
    });
  } catch {
    throw new TypeError("journal payload must be JSON-compatible");
  }
  if (json === undefined) throw new TypeError("journal payload must be JSON-compatible");
  return parseControlFrame(new TextEncoder().encode(`${json}\n`));
}

function digest(value: ControlValue): string {
  const parsed = journalPayload(value);
  return createHash("sha256").update(parsed.logicalIdentity).digest("hex");
}

/** Internal readback check; never records or authorizes an effect. */
export function matchesJournalOperation(effect: JournalEffect, operation: ControlValue): boolean {
  try {
    return digest(operation) === effect.operationDigest;
  } catch {
    return false;
  }
}

function responseError(name: string, message: string): Error {
  if (name === "JournalConflictError") return new JournalConflictError(message);
  const error = new Error(message);
  error.name = name;
  return error;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function validFaithfulIdentifier(value: unknown): value is string {
  return validIdentifier(value) && utf8Decoder.decode(utf8Encoder.encode(value)) === value;
}

function validSequence(value: unknown): value is string {
  return typeof value === "string" && /^(?:[1-9]\d{0,127})$/u.test(value);
}

function validSequenceCut(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9]\d{0,127})$/u.test(value);
}

function checkedSessionDiscoveryScope(value: unknown): JournalSessionDiscoveryScope {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["runtimeId", "historyId", "clientId"]) ||
    !validIdentifier(value["runtimeId"]) ||
    !validIdentifier(value["historyId"]) ||
    (value["clientId"] !== null && !validIdentifier(value["clientId"]))
  ) {
    throw new TypeError("journal session discovery scope is invalid");
  }
  return {
    runtimeId: value["runtimeId"],
    historyId: value["historyId"],
    clientId: value["clientId"],
  };
}

function checkedSessionDiscoveryBatch(
  value: unknown,
  scope: JournalSessionDiscoveryScope,
): JournalSessionDiscoveryBatch {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["sessions", "truncated"]) ||
    !Array.isArray(value["sessions"]) ||
    value["sessions"].length > MAX_JOURNAL_DISCOVERY_RESULTS ||
    typeof value["truncated"] !== "boolean" ||
    (value["truncated"] && value["sessions"].length !== MAX_JOURNAL_DISCOVERY_RESULTS)
  ) {
    throw new Error("journal worker returned an invalid session discovery batch");
  }
  const sessions: EventHistoryIdentity[] = [];
  let previous: string | undefined;
  for (const identity of value["sessions"]) {
    if (
      !isRecord(identity) ||
      !exactKeys(identity, ["runtimeId", "historyId", "sessionId"]) ||
      identity["runtimeId"] !== scope.runtimeId ||
      identity["historyId"] !== scope.historyId ||
      !validIdentifier(identity["sessionId"]) ||
      (previous !== undefined &&
        Buffer.compare(Buffer.from(previous), Buffer.from(identity["sessionId"])) >= 0)
    ) {
      throw new Error("journal worker returned invalid session discovery identities");
    }
    previous = identity["sessionId"];
    sessions.push(
      Object.freeze({
        runtimeId: scope.runtimeId,
        historyId: scope.historyId,
        sessionId: previous,
      }),
    );
  }
  return Object.freeze({ sessions: Object.freeze(sessions), truncated: value["truncated"] });
}

interface JournalSessionPage {
  readonly sessions: readonly EventHistoryIdentity[];
  readonly nextCursor: string | undefined;
  readonly truncated: boolean;
}

interface SessionPageCursor {
  readonly scope: JournalSessionDiscoveryScope;
  readonly sequenceCut: string;
  readonly afterSessionId: string;
}

interface ConversationSearchCursor {
  readonly scopeKey: string;
  readonly query: string;
  readonly sequenceCut: string;
  readonly afterSequence: string | null;
}

interface ConversationSearchRead {
  readonly sequenceCut: string;
  readonly hits: readonly ConversationSearchHit[];
}

const MAX_SESSION_PAGE_CURSOR_PAYLOAD_BYTES = 4 * 256 * 6 + 128 + 128;
const MAX_SESSION_PAGE_CURSOR_LENGTH =
  Math.ceil((MAX_SESSION_PAGE_CURSOR_PAYLOAD_BYTES * 4) / 3) + 44;

function invalidSessionPageCursor(): never {
  throw new TypeError("journal session page cursor is invalid, future, or stale");
}

function invalidConversationTextCursor(): TypeError {
  return new TypeError("conversation text cursor is invalid, foreign, or stale");
}

function invalidConversationAdmissionCursor(): TypeError {
  return new TypeError("conversation admission cursor is invalid, foreign, future, or stale");
}

function invalidConversationSearchCursor(): TypeError {
  return new TypeError("conversation message search cursor is invalid, foreign, or stale");
}

function createConversationSearchCursor(cursor: ConversationSearchCursor, key: Buffer): string {
  const payload = Buffer.from(
    JSON.stringify({ purpose: "conversation-message-search-v1", ...cursor }),
  ).toString("base64url");
  return `${payload}.${createHmac("sha256", key).update(payload).digest("base64url")}`;
}

function checkedConversationSearchCursor(
  value: unknown,
  scopeKey: string,
  query: string,
  key: Buffer,
): ConversationSearchCursor {
  if (
    typeof value !== "string" ||
    value.length > conversationTextLimits.cursorCharacters ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(value)
  )
    throw invalidConversationSearchCursor();
  const [payload, signature] = value.split(".");
  if (payload === undefined || signature === undefined) throw invalidConversationSearchCursor();
  const actual = Buffer.from(signature, "base64url");
  const expected = createHmac("sha256", key).update(payload).digest();
  if (
    actual.length !== expected.length ||
    actual.toString("base64url") !== signature ||
    !timingSafeEqual(actual, expected)
  )
    throw invalidConversationSearchCursor();
  const bytes = Buffer.from(payload, "base64url");
  if (
    bytes.length > conversationTextLimits.cursorCharacters ||
    bytes.toString("base64url") !== payload
  )
    throw invalidConversationSearchCursor();
  let state: unknown;
  try {
    state = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw invalidConversationSearchCursor();
  }
  if (
    !isRecord(state) ||
    !exactKeys(state, ["purpose", "scopeKey", "query", "sequenceCut", "afterSequence"])
  )
    throw invalidConversationSearchCursor();
  const sequenceCut = state["sequenceCut"];
  const afterSequence = state["afterSequence"];
  if (
    state["purpose"] !== "conversation-message-search-v1" ||
    state["scopeKey"] !== scopeKey ||
    state["query"] !== query ||
    !validSequenceCut(sequenceCut) ||
    (afterSequence !== null &&
      (!validSequence(afterSequence) || BigInt(afterSequence) >= BigInt(sequenceCut)))
  )
    throw invalidConversationSearchCursor();
  return {
    scopeKey,
    query,
    sequenceCut,
    afterSequence,
  };
}

function checkedConversationSearchRead(
  value: unknown,
  scope: JournalSessionDiscoveryScope,
  query: string,
  sequenceCut: string | null,
  afterSequence: string | null,
): ConversationSearchRead {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["scope", "query", "sequenceCut", "afterSequence", "hits"]) ||
    value["query"] !== query ||
    value["afterSequence"] !== afterSequence
  )
    throw new Error("journal worker returned an invalid conversation message search page");
  const responseSequenceCut = value["sequenceCut"];
  if (
    !validSequenceCut(responseSequenceCut) ||
    (sequenceCut !== null && responseSequenceCut !== sequenceCut)
  )
    throw new Error("journal worker returned an invalid conversation message search cut");
  let responseScope: JournalSessionDiscoveryScope;
  try {
    responseScope = checkedSessionDiscoveryScope(value["scope"]);
  } catch {
    throw new Error("journal worker returned an invalid conversation message search scope");
  }
  const hits = parseConversationSearchHits(value["hits"]);
  if (
    !sameSessionDiscoveryScope(responseScope, scope) ||
    hits === undefined ||
    hits.some(
      (hit) =>
        BigInt(hit.messageSequence) > BigInt(responseSequenceCut) ||
        (afterSequence !== null && BigInt(hit.messageSequence) >= BigInt(afterSequence)),
    ) ||
    (afterSequence !== null && hits.length === 0)
  )
    throw new Error("journal worker returned nonprogressing conversation message search hits");
  return { sequenceCut: responseSequenceCut, hits };
}

function createSessionPageCursor(cursor: SessionPageCursor, key: Buffer): string {
  const payload = Buffer.from(JSON.stringify(cursor)).toString("base64url");
  return `${payload}.${createHmac("sha256", key).update(payload).digest("base64url")}`;
}

function checkedSessionPageCursor(
  value: unknown,
  scope: JournalSessionDiscoveryScope,
  key: Buffer,
): SessionPageCursor {
  if (typeof value !== "string" || value.length > MAX_SESSION_PAGE_CURSOR_LENGTH) {
    return invalidSessionPageCursor();
  }
  const parts = value.split(".");
  if (parts.length !== 2) return invalidSessionPageCursor();
  const [payloadPart, signaturePart] = parts;
  if (
    typeof payloadPart !== "string" ||
    typeof signaturePart !== "string" ||
    !/^[A-Za-z0-9_-]+$/u.test(payloadPart) ||
    !/^[A-Za-z0-9_-]{43}$/u.test(signaturePart)
  ) {
    return invalidSessionPageCursor();
  }
  const signature = Buffer.from(signaturePart, "base64url");
  const expected = createHmac("sha256", key).update(payloadPart).digest();
  if (
    signature.length !== expected.length ||
    signature.toString("base64url") !== signaturePart ||
    !timingSafeEqual(signature, expected)
  ) {
    return invalidSessionPageCursor();
  }
  const bytes = Buffer.from(payloadPart, "base64url");
  if (
    bytes.length > MAX_SESSION_PAGE_CURSOR_PAYLOAD_BYTES ||
    bytes.toString("base64url") !== payloadPart
  ) {
    return invalidSessionPageCursor();
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(bytes.toString("utf8"));
  } catch {
    return invalidSessionPageCursor();
  }
  if (
    !isRecord(decoded) ||
    !exactKeys(decoded, ["scope", "sequenceCut", "afterSessionId"]) ||
    !validSequenceCut(decoded["sequenceCut"]) ||
    !validIdentifier(decoded["afterSessionId"])
  ) {
    return invalidSessionPageCursor();
  }
  let cursorScope: JournalSessionDiscoveryScope;
  try {
    cursorScope = checkedSessionDiscoveryScope(decoded["scope"]);
  } catch {
    return invalidSessionPageCursor();
  }
  if (!sameSessionDiscoveryScope(cursorScope, scope)) {
    throw new TypeError("journal session page cursor scope does not match");
  }
  return {
    scope: cursorScope,
    sequenceCut: decoded["sequenceCut"],
    afterSessionId: decoded["afterSessionId"],
  };
}

interface JournalSessionPageRead extends JournalSessionDiscoveryBatch {
  readonly sequenceCut: string;
  readonly afterSessionId: string | undefined;
}

function checkedSessionPageRead(
  value: unknown,
  scope: JournalSessionDiscoveryScope,
): JournalSessionPageRead {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["sequenceCut", "sessions", "truncated"]) ||
    !validSequenceCut(value["sequenceCut"])
  ) {
    throw new Error("journal worker returned an invalid session page");
  }
  const batch = checkedSessionDiscoveryBatch(
    { sessions: value["sessions"], truncated: value["truncated"] },
    scope,
  );
  const afterSessionId = batch.sessions.at(-1)?.sessionId;
  if (batch.truncated && afterSessionId === undefined) {
    throw new Error("journal worker returned an empty truncated session page");
  }
  return {
    sequenceCut: value["sequenceCut"],
    afterSessionId,
    ...batch,
  };
}

function sameSessionDiscoveryScope(
  left: JournalSessionDiscoveryScope,
  right: JournalSessionDiscoveryScope,
): boolean {
  return (
    left.runtimeId === right.runtimeId &&
    left.historyId === right.historyId &&
    left.clientId === right.clientId
  );
}

function checkedDiscoveryTarget(
  identity: EventHistoryIdentity,
  clientId: string | null,
): { readonly identity: EventHistoryIdentity; readonly clientId: string | null } {
  if (
    !isRecord(identity) ||
    !exactKeys(identity, ["runtimeId", "historyId", "sessionId"]) ||
    !validIdentifier(identity["runtimeId"]) ||
    !validIdentifier(identity["historyId"]) ||
    !validIdentifier(identity["sessionId"]) ||
    (clientId !== null && !validIdentifier(clientId))
  ) {
    throw new TypeError("journal discovery identity is invalid");
  }
  return {
    identity: {
      runtimeId: identity["runtimeId"],
      historyId: identity["historyId"],
      sessionId: identity["sessionId"],
    },
    clientId,
  };
}

interface JournalSubmissionPageCursor {
  readonly scope: {
    readonly runtimeId: string;
    readonly historyId: string;
    readonly sessionId: string;
    readonly clientId: string | null;
  };
  readonly sequenceCut: string;
  readonly afterSequence: string | null;
}

const JOURNAL_SUBMISSION_PAGE_PURPOSE = "journal-submissions-page-v1";
const MAX_JOURNAL_SUBMISSION_PAGE_CURSOR_BYTES = 8192;
const MAX_JOURNAL_SUBMISSION_PAGE_CURSOR_LENGTH = 16384;

function invalidJournalSubmissionPageCursor(): never {
  throw new TypeError("journal submission page cursor is invalid, foreign, future, or stale");
}

function sameJournalSubmissionPageScope(
  left: JournalSubmissionPageCursor["scope"],
  right: JournalSubmissionPageCursor["scope"],
): boolean {
  return (
    left.runtimeId === right.runtimeId &&
    left.historyId === right.historyId &&
    left.sessionId === right.sessionId &&
    left.clientId === right.clientId
  );
}

function createJournalSubmissionPageCursor(
  cursor: JournalSubmissionPageCursor,
  key: Buffer,
): string {
  const payload = Buffer.from(
    JSON.stringify({
      purpose: JOURNAL_SUBMISSION_PAGE_PURPOSE,
      scope: cursor.scope,
      sequenceCut: cursor.sequenceCut,
      afterSequence: cursor.afterSequence,
    }),
  ).toString("base64url");
  return `${payload}.${createHmac("sha256", key).update(payload).digest("base64url")}`;
}

function checkedJournalSubmissionPageCursor(
  value: unknown,
  scope: JournalSubmissionPageCursor["scope"],
  key: Buffer,
): JournalSubmissionPageCursor {
  if (typeof value !== "string" || value.length > MAX_JOURNAL_SUBMISSION_PAGE_CURSOR_LENGTH)
    return invalidJournalSubmissionPageCursor();
  const parts = value.split(".");
  if (parts.length !== 2) return invalidJournalSubmissionPageCursor();
  const [payload, signature] = parts;
  if (
    typeof payload !== "string" ||
    typeof signature !== "string" ||
    !/^[A-Za-z0-9_-]+$/u.test(payload) ||
    !/^[A-Za-z0-9_-]{43}$/u.test(signature)
  )
    return invalidJournalSubmissionPageCursor();
  const actual = Buffer.from(signature, "base64url");
  const expected = createHmac("sha256", key).update(payload).digest();
  if (
    actual.length !== expected.length ||
    actual.toString("base64url") !== signature ||
    !timingSafeEqual(actual, expected)
  )
    return invalidJournalSubmissionPageCursor();
  const bytes = Buffer.from(payload, "base64url");
  if (
    bytes.length > MAX_JOURNAL_SUBMISSION_PAGE_CURSOR_BYTES ||
    bytes.toString("base64url") !== payload
  )
    return invalidJournalSubmissionPageCursor();
  let decoded: unknown;
  try {
    decoded = JSON.parse(utf8Decoder.decode(bytes));
  } catch {
    return invalidJournalSubmissionPageCursor();
  }
  if (
    !isRecord(decoded) ||
    !exactKeys(decoded, ["purpose", "scope", "sequenceCut", "afterSequence"]) ||
    decoded["purpose"] !== JOURNAL_SUBMISSION_PAGE_PURPOSE ||
    !isRecord(decoded["scope"]) ||
    !exactKeys(decoded["scope"], ["runtimeId", "historyId", "sessionId", "clientId"]) ||
    !validFaithfulIdentifier(decoded["scope"]["runtimeId"]) ||
    !validFaithfulIdentifier(decoded["scope"]["historyId"]) ||
    !validFaithfulIdentifier(decoded["scope"]["sessionId"]) ||
    (decoded["scope"]["clientId"] !== null &&
      !validFaithfulIdentifier(decoded["scope"]["clientId"])) ||
    !validSequenceCut(decoded["sequenceCut"]) ||
    (decoded["afterSequence"] !== null &&
      (!validSequence(decoded["afterSequence"]) ||
        BigInt(decoded["afterSequence"]) > BigInt(decoded["sequenceCut"])))
  )
    return invalidJournalSubmissionPageCursor();
  const cursorScope = {
    runtimeId: decoded["scope"]["runtimeId"],
    historyId: decoded["scope"]["historyId"],
    sessionId: decoded["scope"]["sessionId"],
    clientId: decoded["scope"]["clientId"],
  };
  if (!sameJournalSubmissionPageScope(cursorScope, scope)) {
    throw new TypeError("journal submission page cursor scope does not match");
  }
  return {
    scope: cursorScope,
    sequenceCut: decoded["sequenceCut"],
    afterSequence: decoded["afterSequence"] as string | null,
  };
}

function checkedDiscoveryBatch(
  value: unknown,
  target: { readonly identity: EventHistoryIdentity; readonly clientId: string | null },
): JournalDiscoveryBatch {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["submissions", "truncated"]) ||
    !Array.isArray(value["submissions"]) ||
    value["submissions"].length > MAX_JOURNAL_DISCOVERY_RESULTS ||
    typeof value["truncated"] !== "boolean" ||
    (value["truncated"] && value["submissions"].length !== MAX_JOURNAL_DISCOVERY_RESULTS)
  ) {
    throw new Error("journal worker returned an invalid discovery batch");
  }
  const seen = new Set<string>();
  let priorSequence = 0n;
  const submissions: JournalDiscoverySubmission[] = [];
  for (const candidate of value["submissions"]) {
    if (
      !isRecord(candidate) ||
      !exactKeys(candidate, ["scope", "admissionSequence", "recovery"]) ||
      !isRecord(candidate["scope"]) ||
      !exactKeys(candidate["scope"], ["identity", "clientId", "submissionId"]) ||
      !isRecord(candidate["scope"]["identity"]) ||
      !exactKeys(candidate["scope"]["identity"], ["runtimeId", "historyId", "sessionId"])
    ) {
      throw new Error("journal worker returned invalid discovery metadata");
    }
    const scopeIdentity = candidate["scope"]["identity"];
    const scope = candidate["scope"];
    const admissionSequence = candidate["admissionSequence"];
    const recovery = candidate["recovery"];
    const submissionId = scope["submissionId"];
    if (
      scopeIdentity["runtimeId"] !== target.identity.runtimeId ||
      scopeIdentity["historyId"] !== target.identity.historyId ||
      scopeIdentity["sessionId"] !== target.identity.sessionId ||
      !validIdentifier(scope["clientId"]) ||
      (target.clientId !== null && scope["clientId"] !== target.clientId) ||
      !validIdentifier(submissionId) ||
      !validSequence(admissionSequence) ||
      !["pending", "outcome-unknown", "completed", "terminal"].includes(recovery as string) ||
      seen.has(submissionId)
    ) {
      throw new Error("journal worker returned discovery data outside its requested identity");
    }
    const numericSequence = BigInt(admissionSequence);
    if (numericSequence <= priorSequence) {
      throw new Error("journal worker returned discovery data out of order");
    }
    priorSequence = numericSequence;
    seen.add(submissionId);
    submissions.push({
      scope: {
        identity: { ...target.identity },
        clientId: scope["clientId"],
        submissionId,
      },
      admissionSequence,
      recovery: recovery as JournalDiscoverySubmission["recovery"],
    });
  }
  return Object.freeze({ submissions: Object.freeze(submissions), truncated: value["truncated"] });
}

interface CheckedJournalSubmissionPageRead {
  readonly sequenceCut: string;
  readonly afterSequence: string | null;
  readonly submissions: readonly (JournalSubmissionPageRow & { readonly clientId: string })[];
  readonly more: boolean;
}

function checkedJournalSubmissionPageRead(
  value: unknown,
  target: { readonly identity: EventHistoryIdentity; readonly clientId: string | null },
  requestedCut: string | null,
  afterSequence: string | null,
): CheckedJournalSubmissionPageRead {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["identity", "clientId", "sequenceCut", "afterSequence", "submissions"]) ||
    !isRecord(value["identity"]) ||
    !exactKeys(value["identity"], ["runtimeId", "historyId", "sessionId"]) ||
    value["identity"]["runtimeId"] !== target.identity.runtimeId ||
    value["identity"]["historyId"] !== target.identity.historyId ||
    value["identity"]["sessionId"] !== target.identity.sessionId ||
    value["clientId"] !== target.clientId ||
    !validSequenceCut(value["sequenceCut"]) ||
    (requestedCut !== null && value["sequenceCut"] !== requestedCut) ||
    value["afterSequence"] !== afterSequence ||
    !Array.isArray(value["submissions"]) ||
    value["submissions"].length > MAX_JOURNAL_DISCOVERY_RESULTS + 1
  ) {
    throw new Error("journal worker returned an invalid submission page");
  }
  const candidates = value["submissions"];
  const rows = candidates.map((candidate) => {
    if (
      !isRecord(candidate) ||
      !exactKeys(candidate, ["clientId", "submissionId", "admissionSequence", "recovery"]) ||
      !validIdentifier(candidate["clientId"]) ||
      (target.clientId !== null && candidate["clientId"] !== target.clientId)
    )
      throw new Error("journal worker returned submission metadata outside its requested identity");
    const { clientId, ...row } = candidate;
    return { clientId: clientId as string, row };
  });
  const submissions = parseJournalSubmissionPageRows(
    rows.slice(0, MAX_JOURNAL_DISCOVERY_RESULTS).map(({ row }) => row),
  );
  const lookahead =
    candidates.length > MAX_JOURNAL_DISCOVERY_RESULTS
      ? parseJournalSubmissionPageRows(
          rows.slice(MAX_JOURNAL_DISCOVERY_RESULTS).map(({ row }) => row),
        )
      : undefined;
  if (
    submissions === undefined ||
    (candidates.length > MAX_JOURNAL_DISCOVERY_RESULTS &&
      (submissions.length !== MAX_JOURNAL_DISCOVERY_RESULTS ||
        lookahead === undefined ||
        lookahead.length !== 1))
  ) {
    throw new Error("journal worker returned invalid submission metadata");
  }
  const last = submissions.at(-1);
  const next = lookahead?.[0];
  if (
    (next !== undefined &&
      (last === undefined ||
        BigInt(last.admissionSequence) <= BigInt(next.admissionSequence) ||
        submissions.some((row) => row.submissionId === next.submissionId))) ||
    [...submissions, ...(lookahead ?? [])].some(
      (row) => BigInt(row.admissionSequence) > BigInt(value["sequenceCut"] as string),
    ) ||
    (afterSequence !== null &&
      (submissions[0] === undefined ||
        BigInt(submissions[0].admissionSequence) >= BigInt(afterSequence)))
  ) {
    throw new Error("journal worker returned nonprogressing submission metadata");
  }
  return {
    sequenceCut: value["sequenceCut"],
    afterSequence,
    submissions: submissions.map((row, index) => {
      const source = rows[index];
      if (!source) throw new Error("missing submission owner");
      return { ...row, clientId: source.clientId };
    }),
    more: next !== undefined,
  };
}

export interface PrivateJournal extends QueueJournal {
  readonly children: ChildWorkStore;
  readonly grants: GrantStore;
  /** Owner-only read across client instances within the exact runtime/history/session. */
  readUserSubmission(
    identity: EventHistoryIdentity,
    submissionId: string,
  ): Promise<JournalSubmission | undefined>;
  pageConversationAdmissions(
    identity: EventHistoryIdentity,
    clientId: string | null,
    cursor?: string,
  ): Promise<ConversationAdmissionPage>;
  /** Copies a session's history up to one message into a session that has none; see `forkConversation`. */
  forkConversation(input: ConversationForkInput): Promise<ConversationFork>;
  readForkLinks(): Promise<readonly ForkLink[]>;
  /** Records the session `targetSessionId` as a handoff from `parentSessionId`; refuses a target that already has a link. */
  linkHandoff(input: {
    readonly parentSessionId: string;
    readonly targetSessionId: string;
    readonly excerpt: string;
  }): Promise<void>;
  pageConversationHistory(
    identity: EventHistoryIdentity,
    profileId: string,
    before: HistoryPosition | null,
    limit: number,
    beforeMessageId?: string,
  ): Promise<HistoryRead>;
  pageConversationText(
    scope: ConversationScope,
    cursor?: string,
  ): Promise<ConversationTextPage | undefined>;
  readAdmissionMetadata(scope: ConversationScope): Promise<AdmissionMetadata | undefined>;
  readLatestAdmission(
    identity: EventHistoryIdentity,
    clientId: string | null,
  ): Promise<RecordedSessionSummary | undefined>;
  discoverSessions(scope: JournalSessionDiscoveryScope): Promise<JournalSessionDiscoveryBatch>;
  pageSessions(scope: JournalSessionDiscoveryScope, cursor?: string): Promise<JournalSessionPage>;
  pageSessionCatalog(
    scope: JournalSessionDiscoveryScope,
    query: SessionCatalogQuery,
    cursor?: string,
  ): Promise<SessionCatalogPage>;
  getSessionMetadata(
    scope: JournalSessionDiscoveryScope,
    identity: EventHistoryIdentity,
  ): Promise<SessionMetadata | null>;
  updateSessionMetadata(
    scope: JournalSessionDiscoveryScope,
    identity: EventHistoryIdentity,
    expectedRevision: string,
    values: SessionMetadataValues,
  ): Promise<SessionMetadataResult>;
  pageFilteredSessions(
    scope: JournalSessionDiscoveryScope,
    filter: SessionFilter,
    cursor?: string,
  ): Promise<FilteredSessionPage>;
  searchConversationMessages(
    scope: JournalSessionDiscoveryScope,
    query: string,
    cursor?: string,
  ): Promise<ConversationSearchPage>;
  pageSubmissions(
    identity: EventHistoryIdentity,
    clientId: string | null,
    cursor?: string,
  ): Promise<JournalSubmissionPage>;
}

/**
 * Opens the internal journal candidate. The caller must supply a local-filesystem path;
 * WAL does not support network filesystems, and this candidate makes no power-loss claim.
 */
export async function openJournal(databasePath: string): Promise<PrivateJournal> {
  if (!isAbsolute(databasePath) || databasePath.includes("\0")) {
    throw new TypeError("journal database path must be an absolute file path");
  }

  const worker = new Worker(new URL("./journal-worker.ts", import.meta.url), {
    workerData: { kind: "sypi-journal-candidate", databasePath: resolve(databasePath) },
  });
  const send = worker.postMessage.bind(worker);
  let phase: "starting" | "open" | "closing" | "closed" | "failed" = "starting";
  let failure: Error | undefined;
  let nextId = 0;
  let closeRequestId: number | undefined;
  let closeAcknowledged = false;
  let exitCode: number | undefined;
  let readyResolve!: (build: JournalBuild) => void;
  let readyReject!: (error: Error) => void;
  const ready = new Promise<JournalBuild>((resolveReady, rejectReady) => {
    readyResolve = resolveReady;
    readyReject = rejectReady;
  });
  const pending = new Map<
    number,
    { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void }
  >();
  // This reader-local MAC binds pagination metadata; it grants no journal authority.
  const sessionPageCursorKey = randomBytes(32);
  const exited = new Promise<number>((resolveExit) => worker.once("exit", resolveExit));

  const fail = (error: Error) => {
    if (phase === "closed" || phase === "failed") return;
    phase = "failed";
    failure = error;
    sessionPageCursorKey.fill(0);
    readyReject(error);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };

  worker.on("message", (message: JournalMessage) => {
    if (message.kind === "ready") {
      if (phase !== "starting") return;
      phase = "open";
      readyResolve(message.build);
      return;
    }
    if (message.kind === "fatal") {
      fail(responseError(message.error.name, message.error.message));
      return;
    }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(responseError(message.error.name, message.error.message));
    else {
      if (message.id === closeRequestId) closeAcknowledged = true;
      request.resolve(message.value);
    }
  });
  worker.on("error", (error) => fail(error instanceof Error ? error : new Error(String(error))));
  worker.on("exit", (code) => {
    exitCode = code;
    if (phase === "closing" && closeAcknowledged && code === 0) phase = "closed";
    else if (phase !== "closed")
      fail(new Error(`journal worker exited unexpectedly with code ${code}`));
  });

  const request = <T>(command: JournalCommand): Promise<T> => {
    if (failure) return Promise.reject(failure);
    if (phase !== "open" && command.type !== "close") {
      return Promise.reject(new Error("journal worker is not open"));
    }
    const id = ++nextId;
    if (command.type === "close") {
      closeRequestId = id;
      closeAcknowledged = false;
    }
    return new Promise<T>((resolveRequest, rejectRequest) => {
      pending.set(id, { resolve: (value) => resolveRequest(value as T), reject: rejectRequest });
      try {
        send({ ...command, id } satisfies JournalRequest);
      } catch (error) {
        pending.delete(id);
        rejectRequest(error instanceof Error ? error : new Error(String(error)));
      }
    });
  };

  const terminateOwnedWorker = async () => {
    if (exitCode !== undefined) return;
    try {
      await bounded(
        worker.terminate(),
        WORKER_TERMINATION_TIMEOUT_MS,
        "journal worker termination timed out",
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_WORKER_NOT_RUNNING") throw error;
      await bounded(exited, WORKER_TERMINATION_TIMEOUT_MS, "journal worker exit was not observed");
    }
  };

  const build = await ready;
  let closePromise: Promise<void> | undefined;
  const conversation: ConversationStore = {
    readLatestAssistantText: async (unverifiedScope) => {
      const scope = prepareConversationScope(unverifiedScope);
      const text = await request<unknown>({ type: "conversation-read-assistant-text", scope });
      if (text !== undefined && (typeof text !== "string" || Buffer.byteLength(text) > 1_048_576)) {
        throw new Error("journal worker returned invalid assistant display text");
      }
      return text as string | undefined;
    },
    readSegments: async (unverifiedScope) => {
      const scope = prepareConversationScope(unverifiedScope);
      return request<readonly ConversationSegment[]>({ type: "conversation-read-segments", scope });
    },
    appendRecord: async (input) => {
      const write = prepareConversationWrite(input);
      const record = await request<StoredConversationRecord>({
        type: "conversation-append",
        write,
      });
      return decodeConversationRecord(record);
    },
    completeSubmission: async (unverifiedScope, interruptedEffectId) => {
      const scope = prepareConversationScope(unverifiedScope);
      if (
        interruptedEffectId !== undefined &&
        (typeof interruptedEffectId !== "string" ||
          interruptedEffectId.length === 0 ||
          interruptedEffectId.length > 256 ||
          interruptedEffectId.includes("\0"))
      )
        throw new TypeError("interrupted effect identity is invalid");
      const completion = await request<ConversationCompletion>({
        type: "conversation-complete",
        scope,
        ...(interruptedEffectId === undefined ? {} : { interruptedEffectId }),
      });
      return completion.completed;
    },
    captureRequestCut: async (input) => {
      const cut = prepareConversationCut(input);
      const stored = await request<StoredConversationCut>({
        type: "conversation-capture-cut",
        request: cut,
      });
      return decodeConversationCut(stored);
    },
    readRequestCut: async (unverifiedScope, unverifiedRequestId) => {
      const { scope, requestId } = prepareConversationCutRead({
        ...unverifiedScope,
        requestId: unverifiedRequestId,
      });
      const stored = await request<StoredConversationCut | undefined>({
        type: "conversation-read-cut",
        scope,
        requestId,
      });
      return stored === undefined ? undefined : decodeConversationCut(stored);
    },
  };
  return {
    grants: {
      read: (profileId) =>
        request<AuthoritySnapshot>({ type: "grant-store", command: { kind: "read", profileId } }),
      approve: (offers, createdAt) =>
        request<ConsentReceipt[]>({
          type: "grant-store",
          command: { kind: "approve", offers, createdAt },
        }),
      withdrawApproval: (receipts, revokedAt) =>
        request<void>({
          type: "grant-store",
          command: { kind: "withdraw-approval", receipts, revokedAt },
        }),
      offer: (offer) => request<void>({ type: "grant-store", command: { kind: "offer", offer } }),
      resolve: (offer, choice, createdAt) =>
        request<ConsentReceipt>({
          type: "grant-store",
          command: { kind: "resolve", offer, choice, createdAt },
        }),
      revoke: (input) =>
        request<AuthoritySnapshot>({ type: "grant-store", command: { kind: "revoke", ...input } }),
      recordLegacy: (profileId, source) =>
        request<void>({ type: "grant-store", command: { kind: "legacy", profileId, source } }),
      setMode: (profileId, mode) =>
        request<void>({ type: "grant-store", command: { kind: "mode", profileId, mode } }),
      migrate: (input) =>
        request<ConsentReceipt>({ type: "grant-store", command: { kind: "migrate", ...input } }),
      starter: (offers, createdAt) =>
        request<ConsentReceipt[]>({
          type: "grant-store",
          command: { kind: "starter", offers, createdAt },
        }),
    },
    build,
    conversation,
    children: {
      read: (parentRunId) =>
        request({ type: "child-store", command: { kind: "read", parentRunId } }),
      readSession: (identity) =>
        request({ type: "child-store", command: { kind: "read-session", identity } }),
      update: (snapshot, expectedVersion) =>
        request({ type: "child-store", command: { kind: "update", snapshot, expectedVersion } }),
      handoff: (receipt) => request({ type: "child-store", command: { kind: "handoff", receipt } }),
    },
    compaction: {
      appendAttempt: (attempt) =>
        request<void>({ type: "compaction", command: { kind: "attempt", attempt } }),
      commit: (checkpoint) =>
        request<CompactionCheckpoint>({
          type: "compaction",
          command: { kind: "commit", checkpoint },
        }),
      latest: (scope) =>
        request<CompactionCheckpoint | undefined>({
          type: "compaction",
          command: { kind: "latest", scope },
        }),
      read: (scope, id) =>
        request<CompactionCheckpoint | undefined>({
          type: "compaction",
          command: { kind: "read", scope, id },
        }),
      attempts: (scope, requestId) =>
        request<readonly CompactionAttempt[]>({
          type: "compaction",
          command: { kind: "attempts", scope, requestId },
        }),
    },
    forkConversation: (input) => request({ type: "conversation-fork", input }),
    readForkLinks: () => request({ type: "conversation-fork-links" }),
    linkHandoff: (input) => request({ type: "conversation-handoff-link", input }),
    pageConversationHistory: (identity, profileId, before, limit, beforeMessageId) =>
      request({
        type: "conversation-history-page",
        identity,
        profileId,
        before,
        limit,
        ...(beforeMessageId === undefined ? {} : { beforeMessageId }),
      }),
    pageConversationAdmissions: async (identity, clientId, cursor) => {
      const target = checkedDiscoveryTarget(identity, clientId);
      const encoder = new TextEncoder();
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      if (
        [
          target.identity.runtimeId,
          target.identity.historyId,
          target.identity.sessionId,
          target.clientId,
        ].some(
          (id) =>
            id !== null && (!validIdentifier(id) || decoder.decode(encoder.encode(id)) !== id),
        )
      )
        throw new TypeError("invalid conversation admission identity");
      const scopeKey = JSON.stringify([
        target.identity.runtimeId,
        target.identity.historyId,
        target.identity.sessionId,
        target.clientId,
      ]);
      const purpose = "conversation-admissions-page-v1";
      const invalid = invalidConversationAdmissionCursor;
      const sign = (sequenceCut: string, afterSequence: string | null) => {
        const payload = Buffer.from(
          JSON.stringify({ purpose, scopeKey, sequenceCut, afterSequence }),
        ).toString("base64url");
        return `${payload}.${createHmac("sha256", sessionPageCursorKey).update(payload).digest("base64url")}`;
      };
      let sequenceCut: string | null = null;
      let afterSequence: string | null = null;
      if (cursor !== undefined) {
        if (
          typeof cursor !== "string" ||
          cursor.length > 16384 ||
          !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(cursor)
        )
          throw invalid();
        const [payload, signature] = cursor.split(".");
        if (payload === undefined || signature === undefined) throw invalid();
        const actual = Buffer.from(signature, "base64url");
        const expected = createHmac("sha256", sessionPageCursorKey).update(payload).digest();
        if (
          actual.length !== expected.length ||
          actual.toString("base64url") !== signature ||
          !timingSafeEqual(actual, expected)
        )
          throw invalid();
        const bytes = Buffer.from(payload, "base64url");
        if (bytes.toString("base64url") !== payload) throw invalid();
        let state: unknown;
        try {
          state = JSON.parse(bytes.toString("utf8"));
        } catch {
          throw invalid();
        }
        if (
          !isRecord(state) ||
          !exactKeys(state, ["purpose", "scopeKey", "sequenceCut", "afterSequence"]) ||
          state["purpose"] !== purpose ||
          state["scopeKey"] !== scopeKey ||
          !validSequenceCut(state["sequenceCut"]) ||
          (state["afterSequence"] !== null &&
            (!validSequence(state["afterSequence"]) ||
              BigInt(state["afterSequence"]) > BigInt(state["sequenceCut"])))
        )
          throw invalid();
        sequenceCut = state["sequenceCut"];
        afterSequence = state["afterSequence"] as string | null;
      }
      const value = await request<unknown>({
        type: "conversation-admissions-page",
        ...target,
        sequenceCut,
        afterSequence,
      });
      if (
        !isRecord(value) ||
        !exactKeys(value, [
          "identity",
          "clientId",
          "sequenceCut",
          "afterSequence",
          "admissions",
          "more",
        ]) ||
        !isRecord(value["identity"]) ||
        !exactKeys(value["identity"], ["runtimeId", "historyId", "sessionId"]) ||
        value["identity"]["runtimeId"] !== target.identity.runtimeId ||
        value["identity"]["historyId"] !== target.identity.historyId ||
        value["identity"]["sessionId"] !== target.identity.sessionId ||
        value["clientId"] !== target.clientId ||
        !validSequenceCut(value["sequenceCut"]) ||
        (sequenceCut !== null && value["sequenceCut"] !== sequenceCut) ||
        value["afterSequence"] !== afterSequence ||
        typeof value["more"] !== "boolean"
      )
        throw new Error("invalid conversation admission page");
      const admissions = parseConversationAdmissions(value["admissions"]);
      if (
        admissions === undefined ||
        (value["more"] && admissions.length !== 32) ||
        (afterSequence !== null && admissions.length === 0) ||
        admissions.some(
          (row) =>
            BigInt(row.admissionSequence) > BigInt(value["sequenceCut"] as string) ||
            (afterSequence !== null && BigInt(row.admissionSequence) >= BigInt(afterSequence)),
        )
      )
        throw new Error("nonprogressing conversation admission page");
      const current = sign(value["sequenceCut"], afterSequence);
      const last = admissions.at(-1);
      const nextCursor =
        value["more"] && last ? sign(value["sequenceCut"], last.admissionSequence) : undefined;
      if (nextCursor === current) throw new Error("nonprogressing conversation admission cursor");
      return Object.freeze({ admissions, cursor: current, nextCursor });
    },
    pageConversationText: async (unverifiedScope, cursor) => {
      const scope = prepareConversationScope(unverifiedScope);
      const purpose = "conversation-text-page-v1";
      const scopeKey = JSON.stringify([
        scope.identity.runtimeId,
        scope.identity.historyId,
        scope.identity.sessionId,
        scope.clientId,
        scope.submissionId,
        scope.profileId,
      ]);
      const sign = (sequenceCut: string, afterSequence: string, offset: number) => {
        const payload = Buffer.from(
          JSON.stringify({ purpose, scopeKey, sequenceCut, afterSequence, offset }),
        ).toString("base64url");
        return `${payload}.${createHmac("sha256", sessionPageCursorKey).update(payload).digest("base64url")}`;
      };
      let sequenceCut: string | null = null;
      let afterSequence = "0";
      let offset = 0;
      if (cursor !== undefined) {
        if (
          typeof cursor !== "string" ||
          cursor.length > conversationTextLimits.cursorCharacters ||
          !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(cursor)
        )
          throw invalidConversationTextCursor();
        const [payload, signature] = cursor.split(".");
        if (payload === undefined || signature === undefined) throw invalidConversationTextCursor();
        const expected = createHmac("sha256", sessionPageCursorKey).update(payload).digest();
        const actual = Buffer.from(signature, "base64url");
        if (
          actual.length !== expected.length ||
          actual.toString("base64url") !== signature ||
          !timingSafeEqual(actual, expected)
        )
          throw invalidConversationTextCursor();
        const bytes = Buffer.from(payload, "base64url");
        if (bytes.toString("base64url") !== payload) throw invalidConversationTextCursor();
        let state: unknown;
        try {
          state = JSON.parse(bytes.toString("utf8"));
        } catch {
          throw invalidConversationTextCursor();
        }
        if (
          !isRecord(state) ||
          !exactKeys(state, ["purpose", "scopeKey", "sequenceCut", "afterSequence", "offset"]) ||
          state["purpose"] !== purpose ||
          state["scopeKey"] !== scopeKey ||
          !validSequenceCut(state["sequenceCut"]) ||
          !validSequenceCut(state["afterSequence"]) ||
          BigInt(state["afterSequence"]) > BigInt(state["sequenceCut"]) ||
          typeof state["offset"] !== "number" ||
          !Number.isSafeInteger(state["offset"]) ||
          state["offset"] < 0 ||
          state["offset"] > 1_048_576 ||
          (state["afterSequence"] === "0" && state["offset"] !== 0)
        )
          throw invalidConversationTextCursor();
        sequenceCut = state["sequenceCut"];
        afterSequence = state["afterSequence"];
        offset = state["offset"];
      }
      const value = await request<unknown>({
        type: "conversation-text-page",
        scope,
        sequenceCut,
        afterSequence,
        offset,
      });
      if (value === undefined) return undefined;
      if (
        !isRecord(value) ||
        !exactKeys(value, [
          "scope",
          "sequenceCut",
          "afterSequence",
          "offset",
          "messages",
          "more",
        ]) ||
        JSON.stringify(value["scope"]) !== JSON.stringify(scope) ||
        !validSequenceCut(value["sequenceCut"]) ||
        (sequenceCut !== null && value["sequenceCut"] !== sequenceCut) ||
        value["afterSequence"] !== afterSequence ||
        value["offset"] !== offset ||
        typeof value["more"] !== "boolean"
      )
        throw new Error("invalid conversation text page");
      const messages = parseConversationTextParts(value["messages"]);
      if (messages === undefined) throw new Error("invalid conversation text parts");
      const first = messages[0];
      const last = messages.at(-1);
      if (
        (first &&
          (offset > 0
            ? first.sequence !== afterSequence || first.offset !== offset
            : BigInt(first.sequence) <= BigInt(afterSequence) || first.offset !== 0)) ||
        messages.some((part) => BigInt(part.sequence) > BigInt(value["sequenceCut"] as string)) ||
        (value["more"] && messages.length !== conversationTextLimits.partsPerPage) ||
        (!value["more"] && last && !last.final) ||
        (offset > 0 && !first)
      )
        throw new Error("nonprogressing conversation text page");
      const current = sign(value["sequenceCut"], afterSequence, offset);
      const nextCursor =
        value["more"] && last
          ? sign(
              value["sequenceCut"],
              last.sequence,
              last.final ? 0 : last.offset + Buffer.byteLength(last.text),
            )
          : undefined;
      if (nextCursor === current) throw new Error("nonprogressing conversation text cursor");
      return Object.freeze({ messages, cursor: current, nextCursor });
    },
    pageQueue: async (scope, afterSequence = "0") => {
      if (
        !validIdentifier(scope.runtimeId) ||
        !validIdentifier(scope.historyId) ||
        !validSequenceCut(afterSequence)
      )
        throw new TypeError("invalid queue enumeration scope");
      return request({
        type: "queue-page",
        runtimeId: scope.runtimeId,
        historyId: scope.historyId,
        afterSequence,
      });
    },
    admit: async ({ scope: unverifiedScope, payload, enqueue }) => {
      const scope = checkedScope(unverifiedScope);
      const payloadDigest = digest(payload);
      let frozenEnqueue: JournalEnqueue | undefined;
      if (enqueue !== undefined) {
        if (
          !validIdentifier(enqueue.profileId) ||
          !validIdentifier(enqueue.selectionRevision) ||
          !isRecord(enqueue.references) ||
          Object.entries(enqueue.references).some(
            ([key, value]) => !validIdentifier(key) || !validIdentifier(value),
          )
        )
          throw new TypeError("invalid nonsecret enqueue references");
        frozenEnqueue = {
          profileId: enqueue.profileId,
          selectionRevision: enqueue.selectionRevision,
          message: journalPayload(enqueue.message).value,
          references: { ...enqueue.references },
          ...(enqueue.profileRevisions === undefined
            ? {}
            : { profileRevisions: { ...enqueue.profileRevisions } }),
          ...(enqueue.frozenSelection === undefined
            ? {}
            : {
                frozenSelection: JSON.parse(
                  JSON.stringify(enqueue.frozenSelection),
                ) as journalWorkerModule.JournalFrozenSelection,
              }),
          ...(enqueue.child === undefined ? {} : { child: structuredClone(enqueue.child) }),
        };
      }
      return request<JournalTransition>({
        type: "admit",
        scope,
        payloadDigest,
        ...(frozenEnqueue === undefined ? {} : { enqueue: frozenEnqueue }),
      });
    },
    readQueue: (scope) =>
      request<JournalQueueReceipt | undefined>({ type: "queue-read", scope: checkedScope(scope) }),
    readApprovals: (scope) =>
      request<readonly JournalApprovalReceipt[]>({
        type: "approval-read",
        scope: checkedScope(scope),
      }),
    transitionQueue: ({ scope, expectedVersion, state, revalidated = false }) => {
      if (
        !validSequence(expectedVersion) ||
        !["queued", "running", "removed", "suspended", "completed", "failed", "cancelled"].includes(
          state,
        )
      )
        throw new TypeError("invalid queue transition");
      return request<JournalQueueReceipt>({
        type: "queue-transition",
        scope: checkedScope(scope),
        expectedVersion,
        state,
        revalidated,
      });
    },
    resolveApproval: ({ scope, approvalId, target, decision }) => {
      if (!validIdentifier(approvalId) || !["approved", "denied", "cancelled"].includes(decision))
        throw new TypeError("invalid approval decision");
      return request<JournalApprovalReceipt>({
        type: "approval-decision",
        scope: checkedScope(scope),
        approvalId,
        targetDigest: digest(target),
        decision,
      });
    },
    recordIntent: async (unverifiedScope, effectId, operation) => {
      const scope = checkedScope(unverifiedScope);
      if (!effectId || effectId.length > 256)
        throw new TypeError("invalid journal effect identity");
      return request<JournalTransition>({
        type: "intent",
        scope,
        effectId,
        operationDigest: digest(operation),
      });
    },
    recordResult: async (unverifiedScope, effectId, outcome) => {
      const scope = checkedScope(unverifiedScope);
      if (!effectId || effectId.length > 256)
        throw new TypeError("invalid journal effect identity");
      if (!["completed", "failed", "cancelled"].includes(outcome)) {
        throw new TypeError("invalid journal effect outcome");
      }
      return request<JournalTransition>({ type: "result", scope, effectId, outcome });
    },
    readSubmission: async (unverifiedScope) => {
      const scope = checkedScope(unverifiedScope);
      return request<JournalSubmission | undefined>({ type: "read", scope });
    },
    readUserSubmission: async (identity, submissionId) => {
      checkedScope({ identity, clientId: "validation", submissionId });
      return request<JournalSubmission | undefined>({ type: "user-read", identity, submissionId });
    },
    readAdmissionMetadata: async (unverifiedScope) => {
      const scope = checkedScope(unverifiedScope);
      if (
        typeof unverifiedScope.profileId !== "string" ||
        !unverifiedScope.profileId ||
        unverifiedScope.profileId.length > 256 ||
        unverifiedScope.profileId.includes("\0")
      )
        throw new TypeError("invalid admission profile identity");
      return request<AdmissionMetadata | undefined>({
        type: "admission-metadata",
        scope: { ...scope, profileId: unverifiedScope.profileId },
      });
    },
    discoverSessions: async (unverifiedScope) => {
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      const value = await request<unknown>({ type: "discover-sessions", scope });
      return checkedSessionDiscoveryBatch(value, scope);
    },
    pageSessionCatalog: async (unverifiedScope, unverifiedQuery, cursor) => {
      if (phase !== "open") throw failure ?? new Error("journal worker is not open");
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      const query = prepareSessionCatalogQuery(unverifiedQuery);
      const position =
        cursor === undefined
          ? null
          : readSessionCatalogCursor(cursor, scope, query, sessionPageCursorKey);
      const value = await request<unknown>({
        type: "session-catalog-page",
        scope,
        query,
        position,
      });
      if (phase !== "open") throw failure ?? new Error("journal worker is not open");
      if (
        !catalogRecord(value, ["sequenceCut", "revision", "sessions"]) ||
        !catalogSequence(value["sequenceCut"]) ||
        !catalogSequence(value["revision"]) ||
        !Array.isArray(value["sessions"]) ||
        value["sessions"].length > SESSION_CATALOG_PAGE_SIZE + 1 ||
        (position !== null &&
          (position.sequenceCut !== value["sequenceCut"] ||
            position.revision !== value["revision"]))
      )
        throw new Error("invalid session catalogue response");
      const rows = value["sessions"].map(parseSessionCatalogRow);
      const title = sessionTitleKey(query.title);
      const seen = new Set<string>();
      let previous: (typeof rows)[number] | undefined;
      for (const row of rows) {
        if (
          row.identity.runtimeId !== scope.runtimeId ||
          row.identity.historyId !== scope.historyId ||
          seen.has(row.identity.sessionId) ||
          BigInt(row.admissionSequence) > BigInt(value["sequenceCut"]) ||
          BigInt(row.metadata.revision) > BigInt(value["revision"]) ||
          (query.profileId !== null && row.profileId !== query.profileId) ||
          (query.recovery !== null && row.recovery !== query.recovery) ||
          (query.view !== "all" && row.metadata.archived !== (query.view === "archived")) ||
          (query.pinnedOnly && !row.metadata.pinned) ||
          !sessionTitleKey(row.metadata.title ?? row.identity.sessionId).includes(title) ||
          (previous !== undefined && compareSessionCatalogRows(query.order, previous, row) >= 0)
        )
          throw new Error("inconsistent session catalogue response");
        seen.add(row.identity.sessionId);
        previous = row;
      }
      const current = {
        sequenceCut: value["sequenceCut"],
        revision: value["revision"],
        after: position?.after ?? null,
      };
      const last = rows[SESSION_CATALOG_PAGE_SIZE - 1];
      const nextCursor =
        rows.length > SESSION_CATALOG_PAGE_SIZE && last
          ? signSessionCatalogCursor(
              scope,
              query,
              {
                ...current,
                after: {
                  pinned: last.metadata.pinned,
                  sessionId: last.identity.sessionId,
                  key:
                    query.order === "title"
                      ? sessionTitleKey(last.metadata.title ?? last.identity.sessionId)
                      : last.admissionSequence,
                },
              },
              sessionPageCursorKey,
            )
          : null;
      return Object.freeze({
        schemaVersion: 1 as const,
        sessions: Object.freeze(rows.slice(0, SESSION_CATALOG_PAGE_SIZE)),
        sequenceCut: current.sequenceCut,
        revision: current.revision,
        cursor: signSessionCatalogCursor(scope, query, current, sessionPageCursorKey),
        nextCursor,
        truncated: nextCursor !== null,
      });
    },
    getSessionMetadata: async (unverifiedScope, identity) => {
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      checkedDiscoveryTarget(identity, scope.clientId);
      if (identity.runtimeId !== scope.runtimeId || identity.historyId !== scope.historyId)
        throw new TypeError("invalid session metadata target");
      const value = await request<unknown>({ type: "session-metadata-read", scope, identity });
      return value === null ? null : parseSessionMetadata(value);
    },
    updateSessionMetadata: async (
      unverifiedScope,
      identity,
      expectedRevision,
      unverifiedValues,
    ) => {
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      checkedDiscoveryTarget(identity, scope.clientId);
      if (
        identity.runtimeId !== scope.runtimeId ||
        identity.historyId !== scope.historyId ||
        !catalogSequence(expectedRevision)
      )
        throw new TypeError("invalid session metadata target");
      const values = prepareSessionMetadataValues(unverifiedValues);
      return parseSessionMetadataResult(
        await request<unknown>({
          type: "session-metadata-update",
          scope,
          identity,
          expectedRevision,
          values,
        }),
      );
    },
    pageFilteredSessions: async (unverifiedScope, unverifiedFilter, cursor) => {
      if (phase !== "open") throw failure ?? new Error("journal worker is not open");
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      if (Object.values(scope).some((id) => id !== null && !filterIdentifier(id)))
        throw new TypeError("invalid session filter scope");
      const filter = prepareSessionFilter(unverifiedFilter);
      const position =
        cursor === undefined
          ? null
          : readSessionFilterCursor(cursor, scope, filter, sessionPageCursorKey);
      const value = await request<unknown>({
        type: "session-filter-page",
        scope,
        filter,
        sequenceCut: position?.sequenceCut ?? null,
        afterSessionId: position?.afterSessionId ?? null,
      });
      if (phase !== "open") throw failure ?? new Error("journal worker is not open");
      if (
        !filterRecord(value, ["sequenceCut", "sessions"]) ||
        !validSequenceCut(value["sequenceCut"]) ||
        (position !== null && position.sequenceCut !== value["sequenceCut"])
      )
        throw new Error("invalid filtered session metadata");
      const rows = parseFilteredSessionRows(value["sessions"]);
      if (
        rows.some(
          (row) =>
            BigInt(row.admissionSequence) > BigInt(value["sequenceCut"] as string) ||
            (filter.profileId !== null && row.profileId !== filter.profileId) ||
            (filter.recovery !== null && row.recovery !== filter.recovery) ||
            (position !== null &&
              position.afterSessionId !== null &&
              Buffer.compare(Buffer.from(row.sessionId), Buffer.from(position.afterSessionId)) >=
                0),
        )
      )
        throw new Error("invalid filtered session metadata");
      const current = {
        sequenceCut: value["sequenceCut"],
        afterSessionId: position?.afterSessionId ?? null,
      };
      const last = rows[31];
      const nextCursor =
        rows.length > 32 && last
          ? signSessionFilterCursor(
              scope,
              filter,
              { sequenceCut: current.sequenceCut, afterSessionId: last.sessionId },
              sessionPageCursorKey,
            )
          : undefined;
      return Object.freeze({
        scope: Object.freeze(scope),
        filter,
        sessions: Object.freeze(rows.slice(0, 32)),
        cursor: signSessionFilterCursor(scope, filter, current, sessionPageCursorKey),
        ...(nextCursor === undefined ? {} : { nextCursor }),
      });
    },
    readLatestAdmission: async (identity, clientId) => {
      checkedDiscoveryTarget(identity, clientId);
      return request<RecordedSessionSummary | undefined>({
        type: "latest-admission",
        identity,
        clientId,
      });
    },
    pageSessions: async (unverifiedScope, cursor) => {
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      let sequenceCut: string | null = null;
      let afterSessionId: string | null = null;
      if (cursor !== undefined) {
        const state = checkedSessionPageCursor(cursor, scope, sessionPageCursorKey);
        sequenceCut = state.sequenceCut;
        afterSessionId = state.afterSessionId;
      }
      const value = await request<unknown>({
        type: "discover-sessions-page",
        scope,
        sequenceCut,
        afterSessionId,
      });
      const page = checkedSessionPageRead(value, scope);
      const firstSessionId = page.sessions[0]?.sessionId;
      if (
        afterSessionId !== null &&
        firstSessionId !== undefined &&
        Buffer.compare(Buffer.from(afterSessionId), Buffer.from(firstSessionId)) >= 0
      ) {
        throw new Error("journal worker returned session page identities out of order");
      }
      let nextCursor: string | undefined;
      if (page.truncated) {
        if (page.afterSessionId === undefined) {
          throw new Error("journal worker returned an incomplete session continuation");
        }
        nextCursor = createSessionPageCursor(
          {
            scope,
            sequenceCut: page.sequenceCut,
            afterSessionId: page.afterSessionId,
          },
          sessionPageCursorKey,
        );
      }
      return Object.freeze({
        sessions: page.sessions,
        nextCursor,
        truncated: page.truncated,
      });
    },
    searchConversationMessages: async (unverifiedScope, query, cursor) => {
      if (phase !== "open") throw failure ?? new Error("journal worker is not open");
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      if (
        !validFaithfulIdentifier(scope.runtimeId) ||
        !validFaithfulIdentifier(scope.historyId) ||
        (scope.clientId !== null && !validFaithfulIdentifier(scope.clientId))
      )
        throw new TypeError("conversation message search scope is invalid");
      if (!isConversationSearchQuery(query))
        throw new TypeError("conversation message search query is invalid");
      const scopeKey = JSON.stringify([scope.runtimeId, scope.historyId, scope.clientId]);
      let sequenceCut: string | null = null;
      let afterSequence: string | null = null;
      if (cursor !== undefined) {
        const state = checkedConversationSearchCursor(
          cursor,
          scopeKey,
          query,
          sessionPageCursorKey,
        );
        sequenceCut = state.sequenceCut;
        afterSequence = state.afterSequence;
      }
      const value = await request<unknown>({
        type: "conversation-message-search-page",
        scope,
        query,
        sequenceCut,
        afterSequence,
      });
      if (phase !== "open") throw failure ?? new Error("journal worker is not open");
      const page = checkedConversationSearchRead(value, scope, query, sequenceCut, afterSequence);
      const currentCursor = createConversationSearchCursor(
        { scopeKey, query, sequenceCut: page.sequenceCut, afterSequence },
        sessionPageCursorKey,
      );
      const last = page.hits[7];
      const nextCursor =
        page.hits.length > 8 && last
          ? createConversationSearchCursor(
              {
                scopeKey,
                query,
                sequenceCut: page.sequenceCut,
                afterSequence: last.messageSequence,
              },
              sessionPageCursorKey,
            )
          : undefined;
      if (nextCursor === currentCursor)
        throw new Error("nonprogressing conversation message search cursor");
      const hits = Object.freeze(page.hits.slice(0, 8));
      return Object.freeze({
        scope: Object.freeze(scope),
        query,
        hits,
        cursor: currentCursor,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      });
    },
    pageSubmissions: async (unverifiedIdentity, unverifiedClientId, cursor) => {
      const target = checkedDiscoveryTarget(unverifiedIdentity, unverifiedClientId);
      const scope = {
        runtimeId: target.identity.runtimeId,
        historyId: target.identity.historyId,
        sessionId: target.identity.sessionId,
        clientId: target.clientId,
      };
      if (Object.values(scope).some((id) => id !== null && !validFaithfulIdentifier(id))) {
        throw new TypeError("journal submission page identity is invalid");
      }
      let sequenceCut: string | null = null;
      let afterSequence: string | null = null;
      if (cursor !== undefined) {
        const state = checkedJournalSubmissionPageCursor(cursor, scope, sessionPageCursorKey);
        sequenceCut = state.sequenceCut;
        afterSequence = state.afterSequence;
      }
      const value = await request<unknown>({
        type: "journal-submission-page",
        ...target,
        sequenceCut,
        afterSequence,
      });
      if (phase !== "open") throw failure ?? new Error("journal worker is not open");
      const page = checkedJournalSubmissionPageRead(value, target, sequenceCut, afterSequence);
      const currentCursor = createJournalSubmissionPageCursor(
        { scope, sequenceCut: page.sequenceCut, afterSequence: page.afterSequence },
        sessionPageCursorKey,
      );
      const last = page.submissions.at(-1);
      const nextCursor =
        page.more && last
          ? createJournalSubmissionPageCursor(
              {
                scope,
                sequenceCut: page.sequenceCut,
                afterSequence: last.admissionSequence,
              },
              sessionPageCursorKey,
            )
          : undefined;
      if (nextCursor === currentCursor) {
        throw new Error("journal worker returned a nonprogressing submission cursor");
      }
      const submissions = page.submissions.map((row) => ({
        scope: {
          identity: { ...target.identity },
          clientId: row.clientId,
          submissionId: row.submissionId,
        },
        admissionSequence: row.admissionSequence,
        recovery: row.recovery,
      }));
      return Object.freeze({
        submissions: Object.freeze(submissions),
        cursor: currentCursor,
        nextCursor,
      });
    },
    discoverSubmissions: async (unverifiedIdentity, unverifiedClientId) => {
      const target = checkedDiscoveryTarget(unverifiedIdentity, unverifiedClientId);
      const value = await request<unknown>({ type: "discover", ...target });
      return checkedDiscoveryBatch(value, target);
    },
    lastSequence: () => request<string>({ type: "last-sequence" }),
    close: () => {
      if (closePromise) return closePromise;
      if (phase === "closed") return Promise.resolve();
      if (phase !== "open")
        return Promise.reject(failure ?? new Error("journal worker is not open"));
      phase = "closing";
      sessionPageCursorKey.fill(0);
      closePromise = (async () => {
        try {
          await bounded(
            request<void>({ type: "close" }),
            CLOSE_ACK_TIMEOUT_MS,
            "journal worker close acknowledgement timed out",
          );
          const code = await bounded(
            exited,
            WORKER_EXIT_TIMEOUT_MS,
            "journal worker exit timed out after close acknowledgement",
          );
          if (code !== 0) throw new Error(`journal worker exited with code ${code}`);
          phase = "closed";
        } catch (reason) {
          const error = reason instanceof Error ? reason : new Error(String(reason));
          fail(error);
          try {
            await terminateOwnedWorker();
          } catch (terminationError) {
            const detail =
              terminationError instanceof Error
                ? terminationError.message
                : String(terminationError);
            throw new Error(`${error.message}; ${detail}`, { cause: terminationError });
          }
          throw error;
        }
      })();
      return closePromise;
    },
  };
}
