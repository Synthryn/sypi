import { expect, it } from "vitest";
import { parseTransportPolicy } from "../../../../packages/runtime/src/service/application/transport-policy.ts";
import {
  rankAccounts,
  type PoolBinding,
  type QuotaPolicy,
} from "../../../../packages/runtime/src/sessions/provider-fallback.ts";

const later = new Date(Date.now() + 3_600_000).toISOString();
const bind = (
  c: string,
  short: number | null = null,
  weekly: number | null = null,
): PoolBinding => ({
  credentialReference: c,
  modelReference: "m",
  family: "codex",
  model: "m",
  windows: [
    ...(short === null ? [] : [{ name: "five-hour", usedPercent: short, resetsAt: later }]),
    ...(weekly === null ? [] : [{ name: "seven-day", usedPercent: weekly, resetsAt: later }]),
  ],
});
const policy = (accounts: QuotaPolicy["accounts"] = [], reservePct = 10): QuotaPolicy => ({
  reservePct,
  accounts,
  select: "headroom",
});
const order = (quota: QuotaPolicy, ...bindings: PoolBinding[]) =>
  rankAccounts(quota, bindings).map((b) => b.credentialReference);

it("puts a hot short window behind every cooler account, whatever the priority", () => {
  const quota = policy([{ credentialReference: "hot", priority: -5, disabled: false }]);
  expect(order(quota, bind("hot", 87), bind("cool", 70))).toEqual(["cool", "hot"]);
});

it("orders by priority before usage", () => {
  const quota = policy([{ credentialReference: "first", priority: -1, disabled: false }]);
  expect(order(quota, bind("busy", 5), bind("first", 60))).toEqual(["first", "busy"]);
});

it("ranks an account with measured usage before one never measured", () => {
  expect(order(policy(), bind("unknown"), bind("measured", 50))).toEqual(["measured", "unknown"]);
});

it("takes the lowest weekly usage, then the lowest short usage, then the listing order", () => {
  expect(order(policy(), bind("a", 10, 60), bind("b", 40, 20))).toEqual(["b", "a"]);
  expect(order(policy(), bind("a", 40, 20), bind("b", 10, 20))).toEqual(["b", "a"]);
  expect(order(policy(), bind("a", 10, 20), bind("b", 10, 20))).toEqual(["a", "b"]);
});

it("leaves out disabled accounts, accounts inside their reserve and blocked ones", () => {
  const quota = policy([
    { credentialReference: "off", priority: -9, disabled: true },
    { credentialReference: "wide", priority: 0, disabled: false, reservePct: 50 },
  ]);
  expect(
    order(
      quota,
      bind("off", 0),
      bind("full", 100),
      bind("near", 95),
      bind("wide", 60),
      bind("ok", 80),
    ),
  ).toEqual(["ok"]);
});

it("counts a window that already reset as free", () => {
  const spent = {
    ...bind("a"),
    windows: [{ name: "five-hour", usedPercent: 100, resetsAt: new Date(0).toISOString() }],
  };
  expect(order(policy(), spent)).toEqual(["a"]);
});

it("accepts the headroom selection in a transport policy and refuses any other", () => {
  const base = { chain: [], revert: "next-turn", on: "all" };
  const quota = { reservePct: 20, accounts: [] };
  expect(
    parseTransportPolicy({ modelFallback: { ...base, quota: { ...quota, select: "headroom" } } }),
  ).toMatchObject({
    modelFallback: { quota: { select: "headroom" } },
  });
  expect(parseTransportPolicy({ modelFallback: { ...base, quota } })).not.toMatchObject({
    modelFallback: { quota: { select: "headroom" } },
  });
  expect(
    parseTransportPolicy({ modelFallback: { ...base, quota: { ...quota, select: "best" } } }),
  ).toBe("invalid model fallback");
});
