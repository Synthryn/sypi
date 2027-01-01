import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import {
  parseControlFrame,
  type ControlValue,
  type ParsedControlFrame,
} from "../../../../protocol/src/session-contract.ts";
import { isChildWorkSnapshot } from "../../../../protocol/src/child-work-contract.ts";
import { conversationTextLimits } from "../conversation-text.ts";
import { parseConversationSearchHits, type ConversationSearchHit } from "../conversation-search.ts";
import {
  parseJournalSubmissionPageRows,
  type JournalSubmissionPageRow,
} from "../journal-submission-pages.ts";
import {
  MAX_JOURNAL_DISCOVERY_RESULTS,
  type JournalDiscoveryBatch,
  type JournalDiscoverySubmission,
  type JournalScope,
  type JournalSessionDiscoveryScope,
  type JournalSessionDiscoveryBatch,
  type JournalEnqueue,
  type JournalCommand,
  type JournalConflictName,
  type JournalMessage,
  type JournalRequest,
} from "./types.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";

export class JournalConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JournalConflictError";
  }
}

export class RequestCutLimitError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = "RequestCutLimitError";
  }
}

export function bounded<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string | (() => string),
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(typeof message === "string" ? message : message())),
      timeoutMs,
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export function checkedScope(scope: JournalScope): JournalScope {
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

export function journalPayload(value: ControlValue): ParsedControlFrame {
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

export function digest(value: ControlValue): string {
  const parsed = journalPayload(value);
  return createHash("sha256").update(parsed.logicalIdentity).digest("hex");
}

const CONFLICT_NAMES: ReadonlySet<string> = new Set<JournalConflictName>([
  "JournalConflictError",
  "JournalHistoryIncompleteError",
  "JournalAccountMismatchError",
]);

export function responseError(name: string, message: string): Error {
  const error = CONFLICT_NAMES.has(name) ? new JournalConflictError(message) : new Error(message);
  error.name = name;
  return error;
}

export function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function validIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

const stringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every((item) => typeof item === "string");

/**
 * The enqueue a queue row stored. Checks the fields the queue itself reads; the frozen profile
 * snapshot is only required to be an object, because its nested shape belongs to the profile layer.
 */
export function storedEnqueue(json: string): JournalEnqueue {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new TypeError("journal queue row is corrupt: enqueue_json is not valid JSON");
  }
  const child = isRecord(value) ? value["child"] : undefined;
  const frozen = isRecord(value) ? value["frozenSelection"] : undefined;
  if (
    !isRecord(value) ||
    !Object.hasOwn(value, "message") ||
    !validIdentifier(value["profileId"]) ||
    typeof value["selectionRevision"] !== "string" ||
    !stringRecord(value["references"]) ||
    (value["profileRevisions"] !== undefined && !stringRecord(value["profileRevisions"])) ||
    (frozen !== undefined && !(isRecord(frozen) && isRecord(frozen["profile"]))) ||
    (child !== undefined &&
      !(
        isRecord(child) &&
        typeof child["key"] === "string" &&
        typeof child["fingerprint"] === "string" &&
        isChildWorkSnapshot(child["snapshot"]) &&
        (child["retry"] === undefined || child["retry"] === true)
      ))
  )
    throw new TypeError("journal queue row is corrupt: enqueue_json is not a journal enqueue");
  // The checks above cover the fields named; nested frozen-selection members are the profile layer's.
  return value as unknown as JournalEnqueue;
}

const JOURNAL_REQUEST_TYPES = {
  "admission-metadata": true,
  admit: true,
  "approval-decision": true,
  "approval-read": true,
  "child-store": true,
  close: true,
  compaction: true,
  "conversation-admissions-page": true,
  "conversation-append": true,
  "conversation-capture-cut": true,
  "conversation-complete": true,
  "conversation-fork": true,
  "conversation-fork-links": true,
  "conversation-handoff-link": true,
  "conversation-history-page": true,
  "conversation-message-search-page": true,
  "conversation-read-assistant-text": true,
  "context-blocks": true,
  "context-drop": true,
  "context-stamp-request": true,
  "conversation-read-cut": true,
  "conversation-read-segments": true,
  "conversation-text-page": true,
  discover: true,
  "discover-sessions": true,
  "discover-sessions-page": true,
  "grant-store": true,
  intent: true,
  "journal-submission-page": true,
  "last-sequence": true,
  "latest-admission": true,
  "queue-page": true,
  "session-home-latest": true,
  "session-home-private": true,
  "session-private-all": true,
  "session-home-client": true,
  "session-search-records": true,
  "session-search-sessions": true,
  "session-home-read": true,
  "session-home-record": true,
  "session-state-read": true,
  "session-state-write": true,
  "queue-read": true,
  "queue-transition": true,
  read: true,
  result: true,
  "session-catalog-page": true,
  "session-delete": true,
  "session-pack-existing": true,
  "session-pack-import": true,
  "session-pack-read": true,
  "session-filter-page": true,
  "session-metadata-read": true,
  "session-metadata-update": true,
  "user-read": true,
} satisfies Record<JournalCommand["type"], true>;

/** A host-to-worker frame: a correlation id and a known command type; each command checks its own payload. */
export function isJournalRequest(message: unknown): message is JournalRequest {
  return (
    isRecord(message) &&
    typeof message["id"] === "number" &&
    Number.isSafeInteger(message["id"]) &&
    typeof message["type"] === "string" &&
    Object.hasOwn(JOURNAL_REQUEST_TYPES, message["type"])
  );
}

const errorBody = (value: unknown): value is { readonly name: string; readonly message: string } =>
  isRecord(value) && typeof value["name"] === "string" && typeof value["message"] === "string";

/** A worker-to-host frame; anything else is a protocol fault, never a response to act on. */
export function parseJournalMessage(message: unknown): JournalMessage {
  if (isRecord(message)) {
    const build = message["build"];
    if (
      message["kind"] === "ready" &&
      isRecord(build) &&
      typeof build["nodeVersion"] === "string" &&
      typeof build["sqliteVersion"] === "string" &&
      typeof build["sqliteSourceId"] === "string" &&
      build["journalMode"] === "wal"
    )
      return {
        kind: "ready",
        build: {
          nodeVersion: build["nodeVersion"],
          sqliteVersion: build["sqliteVersion"],
          sqliteSourceId: build["sqliteSourceId"],
          journalMode: "wal",
        },
      };
    if (message["kind"] === "fatal" && errorBody(message["error"]))
      return { kind: "fatal", error: message["error"] };
    if (
      message["kind"] === "response" &&
      typeof message["id"] === "number" &&
      Number.isSafeInteger(message["id"]) &&
      (message["error"] === undefined || errorBody(message["error"]))
    )
      return {
        kind: "response",
        id: message["id"],
        value: message["value"],
        ...(message["error"] === undefined ? {} : { error: message["error"] }),
      };
  }
  throw new TypeError("journal worker sent a malformed message");
}

const utf8Encoder = new TextEncoder();

const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function validFaithfulIdentifier(value: unknown): value is string {
  return validIdentifier(value) && utf8Decoder.decode(utf8Encoder.encode(value)) === value;
}

export function validSequence(value: unknown): value is string {
  return typeof value === "string" && /^(?:[1-9]\d{0,127})$/u.test(value);
}

export function validSequenceCut(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9]\d{0,127})$/u.test(value);
}

export function checkedSessionDiscoveryScope(value: unknown): JournalSessionDiscoveryScope {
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

export function checkedSessionDiscoveryBatch(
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

export function invalidConversationTextCursor(): TypeError {
  return new TypeError("conversation text cursor is invalid, foreign, or stale");
}

export function invalidConversationAdmissionCursor(): TypeError {
  return new TypeError("conversation admission cursor is invalid, foreign, future, or stale");
}

function invalidConversationSearchCursor(): TypeError {
  return new TypeError("conversation message search cursor is invalid, foreign, or stale");
}

export function createConversationSearchCursor(
  cursor: ConversationSearchCursor,
  key: Buffer,
): string {
  const payload = Buffer.from(
    JSON.stringify({ purpose: "conversation-message-search-v1", ...cursor }),
  ).toString("base64url");
  return `${payload}.${createHmac("sha256", key).update(payload).digest("base64url")}`;
}

export function checkedConversationSearchCursor(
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

export function checkedConversationSearchRead(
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

export function createSessionPageCursor(cursor: SessionPageCursor, key: Buffer): string {
  const payload = Buffer.from(JSON.stringify(cursor)).toString("base64url");
  return `${payload}.${createHmac("sha256", key).update(payload).digest("base64url")}`;
}

export function checkedSessionPageCursor(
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

export function checkedSessionPageRead(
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

export function checkedDiscoveryTarget(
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

export function createJournalSubmissionPageCursor(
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

export function checkedJournalSubmissionPageCursor(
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
    afterSequence: decoded["afterSequence"],
  };
}

export function checkedDiscoveryBatch(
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

export function checkedJournalSubmissionPageRead(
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
    return { clientId: clientId, row };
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
