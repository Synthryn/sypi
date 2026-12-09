import { expect, it } from "vitest";
import { parseTransportPolicy } from "../../../../packages/runtime/src/service/application/transport-policy.ts";
import {
  accountPool,
  nextFallback,
  NO_FALLBACK,
  quotaAllows,
  type PoolBinding,
} from "../../../../packages/runtime/src/sessions/provider-fallback.ts";

const later = new Date(Date.now() + 3_600_000).toISOString();
const bind = (c: string, used: number | null = null, model = "m"): PoolBinding => ({
  credentialReference: c,
  modelReference: model,
  family: "codex",
  model,
  windows: used === null ? [] : [{ usedPercent: used, resetsAt: later }],
});
const ref = (c: string) => ({ credentialReference: c, modelReference: "m" });

it("tries the other accounts of the failed model by priority, skipping disabled and nearly exhausted ones", () => {
  const quota = {
    reservePct: 10,
    accounts: [
      { credentialReference: "b", priority: 2, disabled: false },
      { credentialReference: "c", priority: 1, disabled: false },
      { credentialReference: "d", priority: 0, disabled: true },
      { credentialReference: "e", priority: 0, disabled: false, reservePct: 50 },
    ],
  };
  const bindings = [
    bind("a"),
    bind("b"),
    bind("c", 95),
    bind("d"),
    bind("e", 60),
    bind("f", 5, "x"),
  ];
  const pool = accountPool(quota, ref("a"), bindings);
  expect(pool.map((r) => r.credentialReference)).toEqual(["d", "e", "c", "b"]);
  const allowed = (r: { credentialReference: string }) =>
    quotaAllows(
      quota,
      bindings.find((b) => b.credentialReference === r.credentialReference) ?? bind("none"),
    );
  expect(nextFallback({ ...NO_FALLBACK, quota }, new Set(["a\u0000m"]), allowed, pool)).toEqual(
    ref("b"),
  );
});

it("lets a window that already reset count as free", () => {
  const quota = { reservePct: 0, accounts: [] };
  const spent = {
    ...bind("a", 100),
    windows: [{ usedPercent: 100, resetsAt: new Date(0).toISOString() }],
  };
  expect(quotaAllows(quota, spent)).toBe(true);
  expect(quotaAllows(quota, bind("a", 100))).toBe(false);
});

it("accepts account routing in a transport policy and refuses a malformed one", () => {
  const quota = {
    reservePct: 20,
    accounts: [{ credentialReference: "c", priority: 1, disabled: true }],
  };
  const base = { chain: [], revert: "next-turn", on: "all" };
  const ok = parseTransportPolicy({ modelFallback: { ...base, quota } });
  expect(ok).toMatchObject({ modelFallback: { quota } });
  expect(
    parseTransportPolicy({ modelFallback: { ...base, quota: { ...quota, reservePct: 100 } } }),
  ).toBe("invalid model fallback");
});
