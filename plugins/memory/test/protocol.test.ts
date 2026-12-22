import { expect, it } from "vitest";
import {
  assertMemoryRecordRoundTrip,
  validateMemoryAction,
  encodeMemoryStateResult,
  type ApprovedMemoryEnvelopePolicy,
  type MemoryRecord,
  type MemoryStateResult,
} from "../src/protocol.ts";
import { selectMemoryObservation, type MemorySnapshot } from "../host/state-model.ts";
const policy: ApprovedMemoryEnvelopePolicy = {
  version: 1,
  frameBytes: 65536,
  identifierBytes: 256,
  collectionEntries: 128,
  nesting: 16,
  envelope: "memory-result-v1",
};
const revision = "00000000-0000-0000-0000-000000000001";
const record = (id: string, text = "needle"): MemoryRecord => ({
  id,
  text,
  source: { kind: "user", label: "copied", reference: null },
  writtenBy: {
    runId: "run",
    operationId: "operation",
    occurrenceId: id,
    packageDigest: "digest",
    generation: "generation",
  },
});
const snapshot = (records: MemoryRecord[]): MemorySnapshot => ({
  revision,
  records,
  lastMutation: {
    occurrenceId: "effect",
    actionDigest: "a".repeat(64),
    beforeRevision: null,
    afterRevision: revision,
  },
});
it("uncertainty refusals round-trip and reject extra fields", () => {
  for (const reason of ["publication-unknown", "evidence-unavailable"] as const) {
    const result: MemoryStateResult = {
      requestId: "\u0000".repeat(256),
      status: "refused",
      reason,
      effects: "none",
    };
    expect(JSON.parse(new TextDecoder().decode(encodeMemoryStateResult(result)))).toEqual(result);
    expect(() =>
      encodeMemoryStateResult({ ...result, snapshot: {} } as MemoryStateResult),
    ).toThrowError(expect.objectContaining({ code: "malformed" }));
  }
  expect(
    new TextDecoder().decode(
      encodeMemoryStateResult({
        requestId: "r",
        status: "refused",
        reason: "publication-unknown",
        effects: "unknown",
      }),
    ),
  ).toContain('"effects":"unknown"');
  expect(
    encodeMemoryStateResult({
      requestId: "r",
      status: "ok",
      revision,
      value: { kind: "read", record: record("one") },
    }).length,
  ).toBeGreaterThan(0);
});
it("only records that round-trip whole are admitted, and byte-limited pages still progress", () => {
  const fitting = record("a", "\u0000".repeat(7000));
  expect(() => assertMemoryRecordRoundTrip(fitting, revision, policy)).not.toThrow();
  const large = record("\u0000".repeat(256), "\u0000".repeat(8192));
  large.source.label = "\u0000".repeat(1024);
  large.source.reference = "\u0000".repeat(256);
  for (const key of [
    "runId",
    "operationId",
    "occurrenceId",
    "packageDigest",
    "generation",
  ] as const)
    large.writtenBy[key] = "\u0000".repeat(256);
  expect(() => assertMemoryRecordRoundTrip(large, revision, policy)).toThrowError(
    expect.objectContaining({ code: "limit-exceeded" }),
  );
  const state = snapshot([fitting, record("b", fitting.text), record("c")]);
  const first = selectMemoryObservation(
    state,
    {
      requestId: "r",
      action: { kind: "export", expectedRevision: null, afterId: null, limit: 32 },
    },
    policy,
  );
  expect(first).toMatchObject({
    status: "ok",
    value: { export: { records: [fitting], nextAfterId: "a" } },
  });
  expect(
    selectMemoryObservation(
      state,
      { requestId: "r", action: { kind: "retrieve", query: "\u0000", limit: 32 } },
      policy,
    ),
  ).toMatchObject({ value: { records: [fitting], more: true } });
  expect(
    selectMemoryObservation(
      state,
      {
        requestId: "r",
        action: { kind: "export", expectedRevision: revision, afterId: "c", limit: 1 },
      },
      policy,
    ),
  ).toMatchObject({ value: { export: { records: [], nextAfterId: null } } });
});
it("a cursor that does not match the snapshot is a revision conflict, and ids sort by code point", () => {
  const state = snapshot([record("a"), record("b")]);
  for (const action of [
    { kind: "export", expectedRevision: null, afterId: "a", limit: 1 },
    { kind: "export", expectedRevision: revision, afterId: "absent", limit: 1 },
    {
      kind: "export",
      expectedRevision: "00000000-0000-0000-0000-000000000002",
      afterId: "a",
      limit: 1,
    },
  ] as const)
    expect(selectMemoryObservation(state, { requestId: "r", action }, policy)).toEqual({
      requestId: "r",
      status: "refused",
      reason: "revision-conflict",
      effects: "none",
    });
  expect(
    selectMemoryObservation(
      state,
      {
        requestId: "r",
        action: { kind: "export", expectedRevision: revision, afterId: "a", limit: 1 },
      },
      policy,
    ),
  ).toMatchObject({ value: { export: { records: [record("b")], nextAfterId: null } } });
  const unicode = snapshot([record("a"), record("aa"), record("\ue000"), record("\u{10000}")]);
  expect(
    selectMemoryObservation(
      unicode,
      { requestId: "r", action: { kind: "retrieve", query: "needle", limit: 32 } },
      policy,
    ),
  ).toMatchObject({ value: { records: unicode.records, more: false } });
  expect(
    selectMemoryObservation(
      unicode,
      {
        requestId: "r",
        action: { kind: "export", expectedRevision: revision, afterId: "\ue000", limit: 1 },
      },
      policy,
    ),
  ).toMatchObject({ value: { export: { records: [record("\u{10000}")], nextAfterId: null } } });
  expect(() =>
    selectMemoryObservation(
      snapshot([record("\u{10000}"), record("\ue000")]),
      { requestId: "r", action: { kind: "read", id: "\ue000" } },
      policy,
    ),
  ).toThrowError(expect.objectContaining({ code: "malformed" }));
  expect(() =>
    validateMemoryAction({ kind: "export", expectedRevision: "bad", afterId: null, limit: 1 }),
  ).toThrowError(expect.objectContaining({ code: "malformed" }));
  expect(() =>
    assertMemoryRecordRoundTrip(record("a"), revision, {
      ...policy,
      version: 2,
    } as unknown as ApprovedMemoryEnvelopePolicy),
  ).toThrowError(expect.objectContaining({ code: "unsupported-schema" }));
});
