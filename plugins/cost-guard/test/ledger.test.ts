import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { meters } from "../src/budget.ts";
import { DEFAULTS } from "../src/config.ts";
import { costOf, dayKey, Ledger } from "../src/ledger.ts";
import { DAY, rig } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));

it("prices a call from the model's price, cached input at its own rate, and prefers a reported cost", () => {
  const config = {
    ...DEFAULTS,
    prices: [
      { model: "big-*", input: 10, output: 30, cachedInput: 1 },
      { model: "big-mini", input: 1, output: 2 },
    ],
  };
  const usage = { input: 1_000_000, output: 100_000, cached: 400_000, costUsd: null };
  expect(costOf(config, "big-large", usage)).toBeCloseTo(6 + 0.4 + 3);
  expect(costOf(config, "big-mini", usage)).toBeCloseTo(1 + 0.2);
  expect(costOf(config, "other", usage)).toBeNull();
  expect(costOf(config, "big-large", { ...usage, costUsd: 0.07 })).toBe(0.07);
});

it("sums days into months per model and drops days past the retention", () => {
  const box = rig();
  boxes.push(box);
  const { ledger } = box;
  const call = (day: string, model: string, usd: number) =>
    ledger.record(
      { sessionId: "s", model, effectId: `${day}${model}${usd}`, at: DAY, day },
      { input: 10, output: 5, cached: null, costUsd: usd },
      usd,
      31,
    );
  call("2026-11-01", "a", 1);
  call("2026-11-02", "a", 2);
  call("2026-11-02", "b", 4);
  call("2026-12-01", "a", 8);
  expect(ledger.total("2026-11").usd).toBe(7);
  expect(ledger.total("2026-11-02").n).toBe(2);
  expect([...ledger.models("2026-11")].map(([m, t]) => [m, t.usd])).toEqual([
    ["a", 3],
    ["b", 4],
  ]);
  for (let day = 3; day <= 31; day++) call(`2026-12-${String(day).padStart(2, "0")}`, "a", 0);
  expect(ledger.total("2026-11-01").n).toBe(0);
  expect(ledger.total("2026-12").usd).toBe(8);
});

it("a new ledger over the same folder keeps the totals and the raises", () => {
  const box = rig();
  boxes.push(box);
  box.ledger.record(
    { sessionId: "s", model: "a", effectId: "e", at: DAY, day: dayKey(DAY, false) },
    { input: 1, output: 1, cached: null, costUsd: 3 },
    3,
    31,
  );
  box.ledger.raise("s", 2, 10, DAY);
  const directory = (box.ledger as unknown as { file: string }).file.replace(
    /\/ledger\.json$/u,
    "",
  );
  const again = new Ledger(directory);
  expect(again.session("s")).toMatchObject({ usd: 3, raiseUsd: 2, raiseTokens: 10 });
  expect(
    again.record(
      { sessionId: "s", model: "a", effectId: "e", at: DAY, day: "x" },
      { input: 1, output: 1, cached: null, costUsd: 3 },
      3,
      31,
    ),
  ).toBe(false);
});

it("meters report percent, the highest threshold crossed and the level", () => {
  const box = rig();
  boxes.push(box);
  const config = { ...DEFAULTS, sessionLimit: 10, warnThresholds: [50, 80] };
  const at = (usd: number) => {
    box.ledger.record(
      {
        sessionId: "m",
        model: "a",
        effectId: `e${box.ledger.session("m").n}`,
        at: DAY,
        day: "2020-01-01",
      },
      { input: 0, output: 0, cached: null, costUsd: usd },
      usd,
      400,
    );
    return meters(config, box.ledger, "m", DAY)[0];
  };
  expect(at(4)).toMatchObject({ percent: 40, crossed: 0, level: "ok" });
  expect(at(1.5)).toMatchObject({ crossed: 50, level: "warn" });
  expect(at(3)).toMatchObject({ crossed: 80, level: "warn" });
  expect(at(1.5)).toMatchObject({ percent: 100, crossed: 100, level: "stop" });
  expect(meters({ ...DEFAULTS }, box.ledger, "m", DAY)).toEqual([]);
});

const copies = (directory: string): string[] =>
  readdirSync(directory)
    .filter((name) => name.startsWith("ledger.json.bad-"))
    .map((name) => readFileSync(join(directory, name), "utf8"));

it("keeps a ledger file it cannot use as .bad-<time> instead of resetting the spend, and starts empty only when there is none", () => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-ledger-"));
  try {
    const file = join(directory, "ledger.json");
    expect(new Ledger(directory).session("s").usd).toBe(0);
    for (const text of [
      "{not json",
      JSON.stringify({ v: 1, days: { d: { m: {} } }, sessions: {}, seen: [], alerts: [] }),
    ]) {
      writeFileSync(file, text);
      const ledger = new Ledger(directory);
      expect(ledger.session("s").usd).toBe(0);
      expect(copies(directory)).toContain(text);
      ledger.raise("s", 1, 1, DAY);
      expect(new Ledger(directory).session("s").raiseUsd).toBe(1);
      rmSync(file);
    }
    // Each damaged file kept its own copy; the second did not replace the first.
    expect(copies(directory)).toHaveLength(2);
    // Not a missing file: a folder where the ledger should be is reported, not treated as empty.
    mkdirSync(file);
    expect(() => new Ledger(directory)).toThrow("EISDIR");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
