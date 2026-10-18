import { expect, it } from "vitest";
import {
  MemoryLifetimeModel,
  validateMemorySnapshot,
  type MemorySnapshot,
} from "../host/state-model.ts";
import type { ApprovedMemoryEnvelopePolicy, MemoryStateResult } from "../src/protocol.ts";
const policy: ApprovedMemoryEnvelopePolicy = {
  version: 1,
  frameBytes: 65536,
  identifierBytes: 256,
  collectionEntries: 128,
  nesting: 16,
  envelope: "memory-result-v1",
};
const empty: MemorySnapshot = { revision: null, records: [], lastMutation: null };
const claim = {
  requestId: "r",
  occurrenceId: "effect",
  binding: "synthetic exact operation binding",
  canonical: '{"kind":"read","id":"a"}',
  mutation: false,
};
const current = { authority: "current", namespace: "current" } as const;
it("SyPi memory distinguishes transport duplicates from exact effect occurrences", () => {
  const model = new MemoryLifetimeModel();
  expect(model.claim(claim)).toEqual({ status: "claimed" });
  expect(model.claim(claim)).toMatchObject({ reason: "duplicate-pending" });
  expect(model.claim({ ...claim, requestId: "alias" })).toMatchObject({
    reason: "duplicate-pending",
  });
  expect(model.claim({ ...claim, canonical: "changed" })).toMatchObject({
    reason: "occurrence-conflict",
  });
  const result: MemoryStateResult = {
    requestId: "r",
    status: "ok",
    revision: null,
    value: { kind: "read", record: null },
  };
  model.complete("effect", result);
  expect(model.release("alias", current)).toEqual({ ...result, requestId: "alias" });
  model.releaseReference("effect");
  model.releasePayload("effect");
  expect(model.claim(claim)).toMatchObject({ reason: "already-terminal" });
  expect(model.release("alias", current)).toMatchObject({ reason: "already-terminal" });
  expect(model.claim({ ...claim, requestId: "second", occurrenceId: "second" })).toEqual({
    status: "claimed",
  });
  const full = new MemoryLifetimeModel();
  let refused = false;
  for (let index = 0; index < 128; index++) {
    const outcome = full.claim({ ...claim, requestId: `r${index}`, occurrenceId: `e${index}` });
    if (outcome.status === "refused") {
      refused = true;
      break;
    }
  }
  expect(refused).toBe(true);
  expect(full.claim({ ...claim, requestId: "r0", occurrenceId: "e0" })).toMatchObject({
    reason: "duplicate-pending",
  });
  const ids = new MemoryLifetimeModel();
  ids.claim(claim);
  for (let index = 1; index < 4096; index++)
    expect(ids.claim({ ...claim, requestId: `alias${index}` })).toMatchObject({
      reason: "duplicate-pending",
    });
  expect(ids.claim({ ...claim, requestId: "overflow" })).toMatchObject({
    reason: "limit-exceeded",
  });
  expect(ids.claim(claim)).toMatchObject({ reason: "duplicate-pending" });
  const aliases = new MemoryLifetimeModel();
  const large = { ...claim, canonical: "x".repeat(60000), binding: "b".repeat(60000) };
  expect(aliases.claim(large)).toEqual({ status: "claimed" });
  const retainedBytes = aliases.retainedPayloadBytes;
  for (let index = 0; index < 64; index++)
    expect(aliases.claim({ ...large, requestId: `large${index}` })).toMatchObject({
      reason: "duplicate-pending",
    });
  expect(aliases.retainedPayloadBytes).toBe(retainedBytes);
  expect(
    aliases.claim({ ...large, requestId: "large0", canonical: `${large.canonical}changed` }),
  ).toMatchObject({ reason: "occurrence-conflict" });
  expect(
    aliases.claim({ ...large, requestId: "large1", binding: `${large.binding}changed` }),
  ).toMatchObject({ reason: "occurrence-conflict" });
  expect(aliases.claim({ ...large, requestId: "other", occurrenceId: "other" })).toEqual({
    status: "claimed",
  });
  expect(aliases.retainedPayloadBytes).toBe(retainedBytes * 2);
  aliases.complete("effect", result);
  aliases.releaseReference("effect");
  aliases.releasePayload("effect");
  expect(aliases.claim({ ...large, requestId: "large0" })).toMatchObject({
    reason: "already-terminal",
  });
  expect(aliases.claim({ ...large, requestId: "large0", binding: "changed" })).toMatchObject({
    reason: "occurrence-conflict",
  });
  expect(aliases.claim({ ...large, requestId: "other", occurrenceId: "other" })).toMatchObject({
    reason: "duplicate-pending",
  });
  let capacityRefusal: MemoryStateResult | undefined;
  for (let index = 0; index < 16; index++) {
    const outcome = aliases.claim({
      ...large,
      requestId: `bounded${index}`,
      occurrenceId: `bounded${index}`,
    });
    if (outcome.status === "refused") {
      capacityRefusal = outcome;
      break;
    }
  }
  expect(capacityRefusal).toMatchObject({
    status: "refused",
    reason: "limit-exceeded",
    effects: "none",
  });
  expect(aliases.retainedPayloadBytes).toBeLessThanOrEqual(2097152);
  expect(aliases.claim({ ...large, requestId: "other", occurrenceId: "other" })).toMatchObject({
    reason: "duplicate-pending",
  });
});
it("SyPi memory holds observational release during unresolved namespace evidence", () => {
  const model = new MemoryLifetimeModel();
  expect(() => validateMemorySnapshot({ ...empty, records: {} }, policy)).toThrowError(
    expect.objectContaining({ code: "malformed" }),
  );
  expect(() =>
    validateMemorySnapshot({ ...empty, records: Array(129).fill(null) }, policy),
  ).toThrowError(expect.objectContaining({ code: "limit-exceeded" }));
  for (const action of [
    { kind: "read", id: "a" },
    { kind: "retrieve", query: "a", limit: 1 },
    { kind: "export", expectedRevision: null, afterId: null, limit: 1 },
  ] as const) {
    for (const namespace of ["unknown", "unavailable"] as const)
      expect(
        model.observe(empty, { requestId: "new", action }, policy, {
          authority: "current",
          namespace,
        }),
      ).toEqual({
        requestId: "new",
        status: "refused",
        reason: namespace === "unknown" ? "publication-unknown" : "evidence-unavailable",
        effects: "none",
      });
    expect(model.observe(empty, { requestId: "new", action }, policy, current)).toMatchObject({
      status: "ok",
    });
  }
  model.claim(claim);
  model.complete("effect", {
    requestId: "r",
    status: "ok",
    revision: null,
    value: { kind: "read", record: null },
  });
  expect(model.release("r", { authority: "current", namespace: "unknown" })).toMatchObject({
    reason: "publication-unknown",
    effects: "none",
  });
  expect(model.release("r", { authority: "foreign-scope", namespace: "unknown" })).toMatchObject({
    reason: "foreign-scope",
  });
  model.claim({ ...claim, requestId: "mutation", occurrenceId: "mutation", mutation: true });
  model.complete("mutation", {
    requestId: "mutation",
    status: "refused",
    reason: "publication-unknown",
    effects: "unknown",
  });
  expect(model.release("mutation", { authority: "current", namespace: "unavailable" })).toEqual({
    requestId: "mutation",
    status: "refused",
    reason: "publication-unknown",
    effects: "unknown",
  });
  expect(() => model.releasePayload("mutation")).toThrowError(
    expect.objectContaining({ code: "malformed" }),
  );
  model.claim({ ...claim, requestId: "none", occurrenceId: "none", mutation: true });
  model.complete("none", {
    requestId: "none",
    status: "refused",
    reason: "revision-conflict",
    effects: "none",
  });
  model.claim({ ...claim, requestId: "published", occurrenceId: "published", mutation: true });
  model.complete("published", {
    requestId: "published",
    status: "ok",
    revision: "00000000-0000-0000-0000-000000000001",
    value: { kind: "written", id: "a" },
  });
  for (const namespace of ["unknown", "unavailable"] as const) {
    expect(model.release("none", { authority: "current", namespace })).toEqual({
      requestId: "none",
      status: "refused",
      reason: namespace === "unknown" ? "publication-unknown" : "evidence-unavailable",
      effects: "none",
    });
    expect(model.release("published", { authority: "current", namespace })).toMatchObject({
      status: "refused",
      effects: "known",
    });
    expect(model.release("mutation", { authority: "current", namespace })).toMatchObject({
      reason: "publication-unknown",
      effects: "unknown",
    });
  }
});
