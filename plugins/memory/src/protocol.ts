export type Id = string;
export type Rev = string;
export type MemorySource = { kind: "user" | "artifact"; label: string; reference: Id | null };
export type MemoryRecord = {
  id: Id;
  text: string;
  source: MemorySource;
  writtenBy: {
    runId: Id;
    operationId: Id;
    occurrenceId: Id;
    packageDigest: Id;
    generation: Id;
    /** When it was written (ms since the epoch) and in which session; absent on older records. */
    writtenAt?: number;
    sessionId?: Id;
  };
};
export type ReadAction = { kind: "read"; id: Id };
export type RetrieveAction = { kind: "retrieve"; query: string; limit: number };
export type ExportAction = {
  kind: "export";
  expectedRevision: Rev | null;
  afterId: Id | null;
  limit: number;
};
export type MemoryAction =
  | ReadAction
  | RetrieveAction
  | ExportAction
  | { kind: "write"; expectedRevision: Rev | null; record: Omit<MemoryRecord, "writtenBy"> }
  | { kind: "delete"; expectedRevision: Rev; id: Id };
export type MemoryStateRequest = {
  requestId: Id;
  operationId: Id;
  occurrenceId: Id;
  action: MemoryAction;
};
export type MemoryExport = {
  format: "sypi-memory-export";
  schemaVersion: 1;
  revision: Rev | null;
  records: MemoryRecord[];
  nextAfterId: Id | null;
};
export type MemoryValue =
  | { kind: "written"; id: Id }
  | { kind: "read"; record: MemoryRecord | null }
  | { kind: "retrieved"; records: MemoryRecord[]; more: boolean }
  | { kind: "deleted"; id: Id; existed: boolean }
  | { kind: "exported"; export: MemoryExport };
const reasons = [
  "not-ready",
  "not-authorized",
  "foreign-scope",
  "stale-generation",
  "revoked",
  "cancelled",
  "revision-conflict",
  "busy",
  "corrupt",
  "unsafe-file",
  "oversized",
  "unsupported-schema",
  "unavailable",
  "limit-exceeded",
  "publication-unknown",
  "duplicate-pending",
  "already-terminal",
  "occurrence-conflict",
  "evidence-unavailable",
] as const;
export type Reason = (typeof reasons)[number];
export type MemoryStateResult =
  | { requestId: Id; status: "ok"; revision: Rev | null; value: MemoryValue }
  | { requestId: Id; status: "refused"; reason: Reason; effects: "none" | "known" | "unknown" };
export type ApprovedMemoryEnvelopePolicy = {
  version: 1;
  frameBytes: 65536;
  identifierBytes: 256;
  collectionEntries: 128;
  nesting: 16;
  envelope: "memory-result-v1";
};
export class MemoryCodecError extends Error {
  readonly code: "malformed" | "unsupported-schema" | "limit-exceeded";
  constructor(code: "malformed" | "unsupported-schema" | "limit-exceeded") {
    super(`Memory data ${code}`);
    this.code = code;
  }
}
const encoder = new TextEncoder();
function fail(code: MemoryCodecError["code"] = "malformed"): never {
  throw new MemoryCodecError(code);
}
export function memoryObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail();
  const object = value as Record<string, unknown>;
  if (Object.keys(object).length !== keys.length || keys.some((key) => !Object.hasOwn(object, key)))
    fail();
  return object;
}
function text(value: unknown, max: number, nonempty = false): asserts value is string {
  if (
    typeof value !== "string" ||
    (nonempty && !value.length) ||
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)
  )
    fail();
  if (encoder.encode(value).length > max) fail("limit-exceeded");
}
export function validateId(value: unknown): asserts value is Id {
  text(value, 256, true);
}
export function validateRevision(value: unknown): asserts value is Rev {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value)
  )
    fail();
}
function nullableRevision(value: unknown) {
  if (value !== null) validateRevision(value);
}
function recordInput(value: unknown, complete: boolean) {
  const object = memoryObject(
    value,
    complete ? ["id", "text", "source", "writtenBy"] : ["id", "text", "source"],
  );
  validateId(object["id"]);
  text(object["text"], 8192);
  const source = memoryObject(object["source"], ["kind", "label", "reference"]);
  if (source["kind"] !== "user" && source["kind"] !== "artifact") fail();
  text(source["label"], 1024);
  if (source["reference"] !== null) validateId(source["reference"]);
  if (complete) {
    const written = object["writtenBy"];
    const stamped =
      written !== null &&
      typeof written === "object" &&
      !Array.isArray(written) &&
      Object.hasOwn(written, "writtenAt");
    const provenance = memoryObject(written, [
      "runId",
      "operationId",
      "occurrenceId",
      "packageDigest",
      "generation",
      ...(stamped ? ["writtenAt", "sessionId"] : []),
    ]);
    const { writtenAt, ...ids } = provenance;
    Object.values(ids).forEach(validateId);
    if (stamped && (!Number.isSafeInteger(writtenAt) || (writtenAt as number) < 0)) fail();
  }
}
export function validateMemoryRecord(value: unknown): asserts value is MemoryRecord {
  recordInput(value, true);
}
function limit(value: unknown) {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 32) fail();
}
function action(value: unknown) {
  if (!value || typeof value !== "object") fail();
  const kind = (value as { kind?: unknown }).kind;
  switch (kind) {
    case "write": {
      const a = memoryObject(value, ["kind", "expectedRevision", "record"]);
      nullableRevision(a["expectedRevision"]);
      recordInput(a["record"], false);
      break;
    }
    case "read": {
      const a = memoryObject(value, ["kind", "id"]);
      validateId(a["id"]);
      break;
    }
    case "delete": {
      const a = memoryObject(value, ["kind", "expectedRevision", "id"]);
      validateRevision(a["expectedRevision"]);
      validateId(a["id"]);
      break;
    }
    case "retrieve": {
      const a = memoryObject(value, ["kind", "query", "limit"]);
      text(a["query"], 1024, true);
      limit(a["limit"]);
      break;
    }
    case "export": {
      const a = memoryObject(value, ["kind", "expectedRevision", "afterId", "limit"]);
      nullableRevision(a["expectedRevision"]);
      if (a["afterId"] !== null) validateId(a["afterId"]);
      limit(a["limit"]);
      break;
    }
    default:
      fail("unsupported-schema");
  }
}
export function validateMemoryAction(value: unknown): asserts value is MemoryAction {
  action(value);
}
function bounds(value: unknown, depth = 1): void {
  if (depth > 16) fail("limit-exceeded");
  if (Array.isArray(value)) {
    if (value.length > 128) fail("limit-exceeded");
    value.forEach((item) => bounds(item, depth + 1));
  } else if (value !== null && typeof value === "object")
    Object.values(value).forEach((item) => bounds(item, depth + 1));
}
export function decodeMemoryStateRequest(input: Uint8Array): MemoryStateRequest {
  if (input.byteLength > 65536) fail("limit-exceeded");
  let value: unknown;
  try {
    if (input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf) fail();
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(input);
    value = JSON.parse(raw);
    if (raw !== `${JSON.stringify(value)}\n`) fail();
  } catch (error) {
    if (error instanceof MemoryCodecError) throw error;
    fail();
  }
  bounds(value);
  const request = memoryObject(value, ["requestId", "operationId", "occurrenceId", "action"]);
  validateId(request["requestId"]);
  validateId(request["operationId"]);
  validateId(request["occurrenceId"]);
  action(request["action"]);
  return value as MemoryStateRequest;
}
function records(value: unknown) {
  if (!Array.isArray(value) || value.length > 128) fail("limit-exceeded");
  value.forEach(validateMemoryRecord);
}
export function encodeMemoryStateResult(result: MemoryStateResult): Uint8Array {
  const object = memoryObject(
    result,
    result.status === "ok"
      ? ["requestId", "status", "revision", "value"]
      : ["requestId", "status", "reason", "effects"],
  );
  validateId(object["requestId"]);
  if (object["status"] === "refused") {
    if (
      !reasons.includes(object["reason"] as Reason) ||
      !["none", "known", "unknown"].includes(object["effects"] as string)
    )
      fail();
  } else if (object["status"] === "ok") {
    nullableRevision(object["revision"]);
    const value = object["value"] as MemoryValue;
    switch (value?.kind) {
      case "written":
        memoryObject(value, ["kind", "id"]);
        validateId(value.id);
        break;
      case "deleted":
        memoryObject(value, ["kind", "id", "existed"]);
        validateId(value.id);
        if (typeof value.existed !== "boolean") fail();
        break;
      case "read":
        memoryObject(value, ["kind", "record"]);
        if (value.record !== null) validateMemoryRecord(value.record);
        break;
      case "retrieved":
        memoryObject(value, ["kind", "records", "more"]);
        records(value.records);
        if (typeof value.more !== "boolean") fail();
        break;
      case "exported": {
        memoryObject(value, ["kind", "export"]);
        const e = memoryObject(value.export, [
          "format",
          "schemaVersion",
          "revision",
          "records",
          "nextAfterId",
        ]);
        if (e["format"] !== "sypi-memory-export" || e["schemaVersion"] !== 1)
          fail("unsupported-schema");
        nullableRevision(e["revision"]);
        if (e["revision"] !== object["revision"]) fail();
        records(e["records"]);
        if (e["nextAfterId"] !== null) validateId(e["nextAfterId"]);
        break;
      }
      default:
        fail();
    }
  } else fail();
  bounds(result);
  const bytes = encoder.encode(`${JSON.stringify(result)}\n`);
  if (bytes.length > 65536) fail("limit-exceeded");
  return bytes;
}
export function validateMemoryEnvelopePolicy(policy: ApprovedMemoryEnvelopePolicy): void {
  const p = memoryObject(policy, [
    "version",
    "frameBytes",
    "identifierBytes",
    "collectionEntries",
    "nesting",
    "envelope",
  ]);
  if (
    p["version"] !== 1 ||
    p["frameBytes"] !== 65536 ||
    p["identifierBytes"] !== 256 ||
    p["collectionEntries"] !== 128 ||
    p["nesting"] !== 16 ||
    p["envelope"] !== "memory-result-v1"
  )
    fail("unsupported-schema");
}
export function compareMemoryIds(a: string, b: string): number {
  const right = b[Symbol.iterator]();
  for (const character of a) {
    const next = right.next();
    if (next.done) return 1;
    const leftPoint = character.codePointAt(0);
    const rightPoint = next.value.codePointAt(0);
    if (leftPoint === undefined || rightPoint === undefined) fail();
    if (leftPoint !== rightPoint) return leftPoint - rightPoint;
  }
  return right.next().done ? 0 : -1;
}
export function canonicalizeMemoryAction(actionValue: MemoryAction): string {
  action(actionValue);
  function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value !== null && typeof value === "object") {
      const object = value as Record<string, unknown>;
      return `{${Object.keys(object)
        .toSorted(compareMemoryIds)
        .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
        .join(",")}}`;
    }
    return JSON.stringify(value);
  }
  return canonical(actionValue);
}
export const worstMemoryRequestId = "\u0000".repeat(256);
export function assertMemoryRecordRoundTrip(
  record: MemoryRecord,
  revision: Rev,
  policy: ApprovedMemoryEnvelopePolicy,
): void {
  validateMemoryEnvelopePolicy(policy);
  validateMemoryRecord(record);
  validateRevision(revision);
  const values: MemoryValue[] = [
    { kind: "read", record },
    ...[false, true].map((more) => ({ kind: "retrieved" as const, records: [record], more })),
    ...[null, record.id].map((nextAfterId) => ({
      kind: "exported" as const,
      export: {
        format: "sypi-memory-export" as const,
        schemaVersion: 1 as const,
        revision,
        records: [record],
        nextAfterId,
      },
    })),
  ];
  values.forEach((value) =>
    encodeMemoryStateResult({ requestId: worstMemoryRequestId, status: "ok", revision, value }),
  );
  reasons.forEach((reason) =>
    ["none", "known", "unknown"].forEach((effects) =>
      encodeMemoryStateResult({
        requestId: worstMemoryRequestId,
        status: "refused",
        reason,
        effects: effects as "none" | "known" | "unknown",
      }),
    ),
  );
}
