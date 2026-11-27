import { expect, it } from "vitest";
import {
  assertMemoryRecordRoundTrip,
  decodeMemoryStateRequest,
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
const frame = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);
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
it("SyPi memory rejects lossy raw decode and enforces closed uncertainty refusals", () => {
  const request = {
    requestId: "request",
    operationId: "operation",
    occurrenceId: "effect",
    action: { kind: "read", id: "one" },
  };
  expect(decodeMemoryStateRequest(frame(request))).toEqual(request);
  const raw = new TextDecoder().decode(frame(request));
  for (const invalid of [
    raw.replace('"id":"one"', '"id":"one","id":"two"'),
    raw.replace('"id":"one"', '"id":"one","\\u0069d":"two"'),
    raw.trim(),
    ` ${raw}`,
    `\ufeff${raw}`,
  ])
    expect(() => decodeMemoryStateRequest(new TextEncoder().encode(invalid))).toThrowError(
      expect.objectContaining({ code: "malformed" }),
    );
  expect(() => decodeMemoryStateRequest(new Uint8Array([0xff]))).toThrowError(
    expect.objectContaining({ code: "malformed" }),
  );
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
it("SyPi memory admits only nontruncating round trip records and progressing byte pages", () => {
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
it("SyPi memory maps schema and semantic cursor failures without inventing reasons", () => {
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
    decodeMemoryStateRequest(
      frame({
        requestId: "r",
        operationId: "o",
        occurrenceId: "e",
        action: { kind: "export", expectedRevision: "bad", afterId: null, limit: 1 },
      }),
    ),
  ).toThrowError(expect.objectContaining({ code: "malformed" }));
  expect(() =>
    assertMemoryRecordRoundTrip(record("a"), revision, {
      ...policy,
      version: 2,
    } as unknown as ApprovedMemoryEnvelopePolicy),
  ).toThrowError(expect.objectContaining({ code: "unsupported-schema" }));
});
