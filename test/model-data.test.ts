/**
 * The committed provider model data is refreshed only on demand, so two things
 * must hold: the gate never reaches a network path, and a refresh reports which
 * model ids disappeared: the change class that breaks a pinned profile.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { compareCatalogs, modelDataAge, staleness } from "../scripts/model-data.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DAY = 86_400_000;
const EPOCH = "2026-01-01T00:00:00.000Z";
const DATA_DIR = join(ROOT, "packages", "ai", "src", "providers", "data");
const GENERATOR = join(ROOT, "packages", "ai", "scripts", "generate-models.ts");

type Manifest = { scripts?: Record<string, string> };

function manifestAt(dir: string): Manifest {
  const path = join(dir, "package.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Manifest) : {};
}

const scripts = manifestAt(ROOT).scripts ?? {};

/** Every workspace whose scripts could reach the generator, root included. */
function workspaceDirs(): string[] {
  const dirs = [ROOT];
  for (const group of [join(ROOT, "packages"), join(ROOT, "packages", "storage")]) {
    if (!existsSync(group)) continue;
    for (const entry of readdirSync(group, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(group, entry.name);
      if (existsSync(join(dir, "package.json"))) dirs.push(dir);
    }
  }
  return dirs.toSorted();
}

const NPM_RUN = /^npm\s+(?:--prefix\s+(\S+)\s+)?run\s+([\w:-]+)/u;

/**
 * Expands an npm script into the leaf commands it actually executes, following
 * `npm run` and `npm --prefix … run` hops across workspaces. A guard that only
 * inspects one script's text misses the generator sitting two hops down, which
 * is exactly how a binary build reached it.
 */
function reachableCommands(dir: string, script: string, seen = new Set<string>()): string[] {
  const key = `${dir}#${script}`;
  if (seen.has(key)) return [];
  seen.add(key);
  const body = manifestAt(dir).scripts?.[script];
  if (body === undefined) return [];
  const leaves: string[] = [];
  for (const segment of body.split("&&").map((part) => part.trim())) {
    const hop = NPM_RUN.exec(segment);
    if (hop === null) {
      leaves.push(segment);
      continue;
    }
    leaves.push(
      ...reachableCommands(hop[1] === undefined ? dir : join(dir, hop[1]), hop[2] ?? "", seen),
    );
  }
  return leaves;
}

function label(dir: string): string {
  return relative(ROOT, dir) || ".";
}

function hashDataDir(): string {
  const digest = createHash("sha256");
  for (const name of readdirSync(DATA_DIR).toSorted()) {
    digest.update(name).update(readFileSync(join(DATA_DIR, name)));
  }
  return digest.digest("hex");
}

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
    // The refresh script is the one network path in model-data tooling, so
    // nothing the gate runs may reach for it.
    const check = scripts["check"] ?? "";
    expect(check).not.toContain("scripts/model-data");
    expect(check).toContain("build:packages");
    // The gate's package builds run through scripts/build-packages.mjs; the ai
    // build it invokes must stay the offline validation build, never the
    // generator/refresh path.
    const buildRunner = readFileSync(join(ROOT, "scripts", "build-packages.mjs"), "utf8");
    expect(scripts["build:packages"]).toContain("scripts/build-packages.mjs");
    // inputs may name the generator file for mtime freshness, but the runner
    // must never execute it (or the refresh script it gates).
    expect(buildRunner).not.toMatch(/run\s+(?:generate-models|model-data)/u);
    expect(buildRunner).toContain('"build:offline"');
  });

  it("keeps the generator out of every build, gate, and publish path", () => {
    // The binary build reached the generator two hops down — through the
    // coding-agent package's build:binary — while build:packages was clean.
    const offenders: string[] = [];
    for (const dir of workspaceDirs()) {
      for (const name of Object.keys(manifestAt(dir).scripts ?? {})) {
        if (!/^(?:build|check|test|prepublishOnly)/u.test(name)) continue;
        const reached = reachableCommands(dir, name);
        if (reached.some((command) => command.includes("generate-models"))) {
          offenders.push(`${label(dir)}#${name}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("gives the deliberate refresh door the only key to the generator", () => {
    const carriers: string[] = [];
    for (const dir of workspaceDirs()) {
      for (const [name, body] of Object.entries(manifestAt(dir).scripts ?? {})) {
        if (body.includes("--allow-refresh")) carriers.push(`${label(dir)}#${name}`);
      }
    }
    expect(carriers).toEqual(["packages/ai#hydrate-model-data"]);
  });

  it("hydrates data without rewriting the vendored provider shards", () => {
    expect(manifestAt(join(ROOT, "packages/ai")).scripts?.["hydrate-model-data"]).toContain(
      "--data-only",
    );
  });

  it.each([["--strict"], ["--strict", "--data-only"]])(
    "refuses to touch committed data when run as %s without the flag",
    (...args: string[]) => {
      // Refusal happens at argument parsing, before the first fetch, so this
      // asserts the guard without the test itself ever needing a provider.
      const before = hashDataDir();
      const result = spawnSync(process.execPath, [GENERATOR, ...args], {
        cwd: ROOT,
        encoding: "utf8",
      });
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toContain("--allow-refresh");
      expect(hashDataDir()).toBe(before);
    },
  );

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

  it("reports capability changes as changed, not as metadata noise", () => {
    const before = fixture({ acme: { one: model(1000, 1) } });
    const changed = model(1000, 1);
    changed["reasoning"] = true;
    const after = fixture({ acme: { one: changed } });
    expect(compareCatalogs(before, after)).toEqual([
      { provider: "acme", added: [], removed: [], changed: ["one"] },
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

  it("reads the committed age offline for the scheduled job to act on", () => {
    const dir = mkdtempSync(join(tmpdir(), "model-data-age-"));
    temps.push(dir);
    const manifest = join(dir, ".manifest.json");
    writeFileSync(manifest, JSON.stringify({ generatedAt: EPOCH }));
    const now = Date.parse(EPOCH) + 45 * DAY;
    expect(modelDataAge(now, { maxAgeDays: undefined, warnDays: 30 }, manifest)).toEqual({
      generatedAt: EPOCH,
      ageDays: 45,
      level: "warn",
    });

    writeFileSync(manifest, JSON.stringify({ generatedAt: "not-a-date" }));
    expect(modelDataAge(now, { maxAgeDays: undefined, warnDays: 30 }, manifest)).toBeUndefined();
    expect(
      modelDataAge(now, { maxAgeDays: undefined, warnDays: 30 }, join(dir, "absent.json")),
    ).toBeUndefined();
  });
});
