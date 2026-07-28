/**
 * The committed provider model data is refreshed only on demand, so two things
 * must hold: the gate never reaches a network path, and a refresh reports which
 * model ids disappeared — the change class that breaks a pinned profile.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { compareCatalogs, staleness } from "../scripts/model-data.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DAY = 86_400_000;
const EPOCH = "2026-01-01T00:00:00.000Z";

type Manifest = { scripts?: Record<string, string> };

const scripts =
  (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Manifest).scripts ?? {};

const temps: string[] = [];

function fixture(models: Record<string, Record<string, unknown>>): string {
  const dir = mkdtempSync(join(tmpdir(), "model-data-test-"));
  temps.push(dir);
  for (const [provider, group] of Object.entries(models)) {
    writeFileSync(join(dir, `${provider}.json`), JSON.stringify({ "openai-completions": group }));
  }
  return dir;
}

const model = (contextWindow: number, input: number): Record<string, unknown> => ({
  contextWindow,
  maxTokens: 4096,
  cost: { input, output: 1, cacheRead: 0, cacheWrite: 0 },
});

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("model data refresh", () => {
  it("keeps every network path out of the gate", () => {
    // check:model-data is offline validation and belongs in the gate. The refresh
    // script is the network path, so nothing the gate runs may reach for it.
    const check = scripts["check"] ?? "";
    expect(check).not.toContain("scripts/model-data");
    expect(check).toContain("build:packages");
    // The ai package's own `build` regenerates from live provider APIs. Other
    // packages have no such step, so only this one is pinned to `build:offline`.
    expect(scripts["build:packages"]).toContain("packages/ai run build:offline");
    expect(scripts["build:packages"]).not.toMatch(/packages\/ai run build(?![:\w])/u);
  });

  it("hydrates data without rewriting the vendored provider shards", () => {
    const ai = JSON.parse(readFileSync(join(ROOT, "packages/ai/package.json"), "utf8")) as Manifest;
    expect(ai.scripts?.["hydrate-model-data"]).toContain("--data-only");
  });

  it("names the model ids a refresh dropped", () => {
    const before = fixture({ acme: { keep: model(1000, 1), gone: model(1000, 1) } });
    const after = fixture({ acme: { keep: model(1000, 1), fresh: model(1000, 1) } });
    expect(compareCatalogs(before, after)).toEqual([
      { provider: "acme", added: ["fresh"], removed: ["gone"], changed: [] },
    ]);
  });

  it("reports a repriced or resized model as changed, not as churn", () => {
    const before = fixture({ acme: { one: model(1000, 1), two: model(1000, 1) } });
    const after = fixture({ acme: { one: model(2000, 1), two: model(1000, 5) } });
    expect(compareCatalogs(before, after)).toEqual([
      { provider: "acme", added: [], removed: [], changed: ["one", "two"] },
    ]);
  });

  it("says nothing when a refresh changes nothing", () => {
    const before = fixture({ acme: { one: model(1000, 1) } });
    const after = fixture({ acme: { one: model(1000, 1) } });
    expect(compareCatalogs(before, after)).toEqual([]);
  });

  it("grades staleness against an injected clock", () => {
    const now = Date.parse(EPOCH) + 40 * DAY;
    expect(staleness(EPOCH, now, { maxAgeDays: undefined, warnDays: 30 })).toEqual({
      ageDays: 40,
      level: "warn",
    });
    expect(staleness(EPOCH, now, { maxAgeDays: 30, warnDays: 30 })).toEqual({
      ageDays: 40,
      level: "over",
    });
    expect(staleness(EPOCH, Date.parse(EPOCH) + DAY, { maxAgeDays: 30, warnDays: 30 })).toEqual({
      ageDays: 1,
      level: "fresh",
    });
  });
});
