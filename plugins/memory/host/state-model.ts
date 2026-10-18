import {
  MemoryCodecError,
  assertMemoryRecordRoundTrip,
  compareMemoryIds,
  encodeMemoryStateResult,
  memoryObject,
  validateId,
  validateMemoryAction,
  validateMemoryEnvelopePolicy,
  validateRevision,
  worstMemoryRequestId,
  type ApprovedMemoryEnvelopePolicy,
  type ExportAction,
  type Id,
  type MemoryRecord,
  type MemoryStateResult,
  type ReadAction,
  type Reason,
  type RetrieveAction,
  type Rev,
} from "../src/protocol.ts";
export type { ApprovedMemoryEnvelopePolicy } from "../src/protocol.ts";
export type MutationEvidence = {
  occurrenceId: Id;
  actionDigest: string;
  beforeRevision: Rev | null;
  afterRevision: Rev;
};
export type MemorySnapshot = {
  revision: Rev | null;
  records: MemoryRecord[];
  lastMutation: MutationEvidence | null;
};
export function validateMemorySnapshot(
  value: unknown,
  policy: ApprovedMemoryEnvelopePolicy,
): asserts value is MemorySnapshot {
  validateMemoryEnvelopePolicy(policy);
  const snapshot = memoryObject(value, ["revision", "records", "lastMutation"]);
  if (!Array.isArray(snapshot["records"])) throw new MemoryCodecError("malformed");
  if (snapshot["records"].length > 128) throw new MemoryCodecError("limit-exceeded");
  if (snapshot["revision"] === null) {
    if (snapshot["records"].length || snapshot["lastMutation"] !== null)
      throw new MemoryCodecError("malformed");
    return;
  }
  validateRevision(snapshot["revision"]);
  const mutation = memoryObject(snapshot["lastMutation"], [
    "occurrenceId",
    "actionDigest",
    "beforeRevision",
    "afterRevision",
  ]);
  validateId(mutation["occurrenceId"]);
  validateRevision(mutation["afterRevision"]);
  if (mutation["beforeRevision"] !== null) validateRevision(mutation["beforeRevision"]);
  if (
    mutation["afterRevision"] !== snapshot["revision"] ||
    mutation["beforeRevision"] === snapshot["revision"] ||
    typeof mutation["actionDigest"] !== "string" ||
    !/^[a-f0-9]{64}$/u.test(mutation["actionDigest"])
  )
    throw new MemoryCodecError("malformed");
  let previous: string | undefined;
  for (const record of snapshot["records"]) {
    assertMemoryRecordRoundTrip(record as MemoryRecord, snapshot["revision"], policy);
    const id = (record as MemoryRecord).id;
    if (previous !== undefined && compareMemoryIds(previous, id) >= 0)
      throw new MemoryCodecError("malformed");
    previous = id;
  }
}
const refused = (
  requestId: Id,
  reason: Reason,
  effects: "none" | "known" | "unknown" = "none",
): MemoryStateResult => ({ requestId, status: "refused", reason, effects });
export function selectMemoryObservation(
  snapshot: MemorySnapshot,
  request: { requestId: Id; action: ReadAction | RetrieveAction | ExportAction },
  policy: ApprovedMemoryEnvelopePolicy,
): MemoryStateResult {
  validateMemorySnapshot(snapshot, policy);
  validateId(request.requestId);
  memoryObject(request, ["requestId", "action"]);
  validateMemoryAction(request.action);
  const { action } = request;
  const success = (
    value: Extract<MemoryStateResult, { status: "ok" }>["value"],
  ): MemoryStateResult => ({
    requestId: request.requestId,
    status: "ok",
    revision: snapshot.revision,
    value: structuredClone(value),
  });
  if (action.kind === "read")
    return success({
      kind: "read",
      record: snapshot.records.find((record) => record.id === action.id) ?? null,
    });
  if (!Number.isInteger(action.limit) || action.limit < 1 || action.limit > 32)
    throw new MemoryCodecError("malformed");
  let candidates: MemoryRecord[];
  if (action.kind === "retrieve") {
    candidates = snapshot.records.filter(
      (record) => record.text.includes(action.query) || record.source.label.includes(action.query),
    );
  } else {
    const first = action.expectedRevision === null && action.afterId === null;
    if (
      !first &&
      (action.expectedRevision === null ||
        action.afterId === null ||
        action.expectedRevision !== snapshot.revision ||
        !snapshot.records.some((record) => record.id === action.afterId))
    )
      return refused(request.requestId, "revision-conflict");
    candidates = snapshot.records.filter(
      (record) => action.afterId === null || compareMemoryIds(record.id, action.afterId) > 0,
    );
  }
  const page = (selected: MemoryRecord[]) => {
    if (action.kind === "retrieve")
      return success({
        kind: "retrieved",
        records: selected,
        more: selected.length < candidates.length,
      });
    let nextAfterId: Id | null = null;
    if (selected.length < candidates.length) {
      const last = selected.at(-1);
      if (last === undefined) throw new MemoryCodecError("malformed");
      nextAfterId = last.id;
    }
    return success({
      kind: "exported",
      export: {
        format: "sypi-memory-export",
        schemaVersion: 1,
        revision: snapshot.revision,
        records: selected,
        nextAfterId,
      },
    });
  };
  let selected: MemoryRecord[] = [];
  for (let count = 1; count <= Math.min(candidates.length, action.limit); count++) {
    const next = candidates.slice(0, count);
    try {
      encodeMemoryStateResult({ ...page(next), requestId: worstMemoryRequestId });
    } catch (error) {
      if (!(error instanceof MemoryCodecError) || error.code !== "limit-exceeded") throw error;
      continue;
    }
    selected = next;
  }
  if (candidates.length && !selected.length) return refused(request.requestId, "limit-exceeded");
  return page(selected);
}

// Fixture-friendly data transitions only: these observations neither issue nor verify authority.
export type MemoryReleaseEvidence = {
  authority: "current" | "foreign-scope" | "revoked" | "stale-generation" | "not-authorized";
  namespace: "current" | "unknown" | "unavailable";
};
type Entry = {
  binding: string;
  canonical: string;
  result: MemoryStateResult | null;
  released: boolean;
  mutation: boolean;
  bytes: number;
  references: number;
};
export class MemoryLifetimeModel {
  private readonly requests = new Map<Id, { occurrenceId: Id; entry: Entry }>();
  private readonly occurrences = new Map<Id, Entry>();
  private bytes = 0;
  get retainedPayloadBytes(): number {
    return this.bytes;
  }
  claim(request: {
    requestId: Id;
    occurrenceId: Id;
    binding: string;
    canonical: string;
    mutation: boolean;
  }): { status: "claimed" } | MemoryStateResult {
    validateId(request.requestId);
    validateId(request.occurrenceId);
    const previous = this.requests.get(request.requestId);
    if (
      previous &&
      (previous.occurrenceId !== request.occurrenceId ||
        previous.entry.binding !== request.binding ||
        previous.entry.canonical !== request.canonical)
    )
      return refused(request.requestId, "occurrence-conflict");
    const entry = this.occurrences.get(request.occurrenceId);
    if (entry && (entry.binding !== request.binding || entry.canonical !== request.canonical))
      return refused(request.requestId, "occurrence-conflict");
    if (!previous && this.requests.size >= 4096)
      return refused(request.requestId, "limit-exceeded");
    const bytes = new TextEncoder().encode(request.canonical + request.binding).length + 65536;
    if (
      !entry &&
      ([...this.occurrences.values()].filter((value) => !value.released).length >= 128 ||
        this.bytes + bytes > 2097152)
    )
      return refused(request.requestId, "limit-exceeded");
    if (entry) {
      this.requests.set(request.requestId, { occurrenceId: request.occurrenceId, entry });
      return entry.result === null && !entry.released
        ? refused(request.requestId, "duplicate-pending")
        : refused(request.requestId, "already-terminal");
    }
    const retained: Entry = {
      binding: request.binding,
      canonical: request.canonical,
      mutation: request.mutation,
      result: null,
      released: false,
      bytes,
      references: 1,
    };
    this.requests.set(request.requestId, { occurrenceId: request.occurrenceId, entry: retained });
    this.occurrences.set(request.occurrenceId, retained);
    this.bytes += bytes;
    return { status: "claimed" };
  }
  complete(occurrenceId: Id, result: MemoryStateResult): void {
    const entry = this.occurrences.get(occurrenceId);
    if (!entry || entry.result !== null || entry.released) throw new MemoryCodecError("malformed");
    encodeMemoryStateResult(result);
    entry.result = structuredClone(result);
  }
  releaseReference(occurrenceId: Id): void {
    const entry = this.occurrences.get(occurrenceId);
    if (!entry || entry.references === 0) throw new MemoryCodecError("malformed");
    entry.references--;
  }
  releasePayload(occurrenceId: Id): void {
    const entry = this.occurrences.get(occurrenceId);
    if (
      !entry ||
      !entry.result ||
      entry.references ||
      (entry.result.status === "refused" && entry.result.effects === "unknown")
    )
      throw new MemoryCodecError("malformed");
    this.bytes -= 65536;
    entry.bytes -= 65536;
    entry.result = null;
    entry.released = true;
  }
  release(requestId: Id, evidence: MemoryReleaseEvidence): MemoryStateResult {
    const request = this.requests.get(requestId);
    if (!request) return refused(requestId, "not-ready");
    const entry = request.entry;
    const effects =
      !entry.mutation || !entry.result
        ? "none"
        : entry.result.status === "ok"
          ? "known"
          : entry.result.effects;
    if (evidence.authority !== "current") return refused(requestId, evidence.authority, effects);
    if (entry.released) return refused(requestId, "already-terminal");
    if (entry.result === null) return refused(requestId, "duplicate-pending");
    if (entry.mutation && entry.result.status === "refused" && entry.result.effects === "unknown")
      return { ...entry.result, requestId };
    if (evidence.namespace !== "current")
      return refused(
        requestId,
        evidence.namespace === "unavailable" ? "evidence-unavailable" : "publication-unknown",
        effects,
      );
    return { ...structuredClone(entry.result), requestId };
  }
  observe(
    snapshot: MemorySnapshot,
    request: { requestId: Id; action: ReadAction | RetrieveAction | ExportAction },
    policy: ApprovedMemoryEnvelopePolicy,
    evidence: MemoryReleaseEvidence,
  ): MemoryStateResult {
    if (evidence.authority !== "current") return refused(request.requestId, evidence.authority);
    if (evidence.namespace !== "current")
      return refused(
        request.requestId,
        evidence.namespace === "unavailable" ? "evidence-unavailable" : "publication-unknown",
      );
    return selectMemoryObservation(snapshot, request, policy);
  }
}
