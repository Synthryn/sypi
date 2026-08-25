/**
 * model-data: reports the age of the committed provider model data, and
 * refreshes it on explicit request. The gate never runs this: refresh needs
 * live provider APIs, and reporting must not make a check depend on the clock.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = join(ROOT, "packages", "ai", "src", "providers", "data");
const MANIFEST = join(DATA_DIR, ".manifest.json");
const DEFAULT_WARN_DAYS = 30;
const MS_PER_DAY = 86_400_000;

type Options = { refresh: boolean; maxAgeDays: number | undefined; warnDays: number };

type ModelFields = string;

type Catalog = Map<string, ModelFields>;

type ProviderDelta = {
  provider: string;
  added: string[];
  removed: string[];
  changed: string[];
};

function fail(message: string): never {
  console.error(`model-data: ${message}`);
  process.exit(1);
}

function readOptions(argv: readonly string[]): Options {
  let wantsRefresh = false;
  let maxAgeDays: number | undefined;
  let warnDays = DEFAULT_WARN_DAYS;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--refresh") {
      wantsRefresh = true;
      continue;
    }
    if (arg === "--max-age" || arg === "--warn-age") {
      const raw = argv[++i];
      const days = Number(raw);
      if (raw === undefined || !Number.isFinite(days) || days < 0) {
        fail(`${arg} needs a number of days - pass e.g. ${arg} 30`);
      }
      if (arg === "--max-age") maxAgeDays = days;
      else warnDays = days;
      continue;
    }
    fail(
      `unknown argument ${JSON.stringify(arg)} - pass --refresh, --max-age <days>, or --warn-age <days>`,
    );
  }
  return { refresh: wantsRefresh, maxAgeDays, warnDays };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonObject(path: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`cannot read ${path} - ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed)) fail(`${path} must contain a JSON object`);
  return parsed;
}

function providerFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((entry) => entry.endsWith(".json") && !entry.startsWith("."))
    .toSorted();
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => [key, canonicalize(entry)]),
  );
}

/** Flattens a provider file into model-id keyed fingerprints of every public field. */
function readCatalog(path: string): Catalog {
  const catalog: Catalog = new Map();
  for (const group of Object.values(readJsonObject(path))) {
    if (!isRecord(group)) continue;
    for (const [modelId, model] of Object.entries(group)) {
      if (!isRecord(model)) continue;
      catalog.set(modelId, JSON.stringify(canonicalize(model)));
    }
  }
  return catalog;
}

function sameFields(a: ModelFields, b: ModelFields): boolean {
  return a === b;
}

export function compareCatalogs(before: string, after: string): ProviderDelta[] {
  const deltas: ProviderDelta[] = [];
  const names = new Set([...providerFiles(before), ...providerFiles(after)]);
  for (const name of [...names].toSorted()) {
    const provider = name.replace(/\.json$/u, "");
    const a = existsSync(join(before, name))
      ? readCatalog(join(before, name))
      : new Map<string, ModelFields>();
    const b = existsSync(join(after, name))
      ? readCatalog(join(after, name))
      : new Map<string, ModelFields>();
    const added = [...b.keys()].filter((id) => !a.has(id)).toSorted();
    const removed = [...a.keys()].filter((id) => !b.has(id)).toSorted();
    const changed: string[] = [];
    for (const [id, fields] of a) {
      const next = b.get(id);
      if (next && !sameFields(fields, next)) changed.push(id);
    }
    if (added.length > 0 || removed.length > 0 || changed.length > 0) {
      deltas.push({ provider, added, removed, changed: changed.toSorted() });
    }
  }
  return deltas;
}

function snapshot(dir: string): string {
  const staging = mkdtempSync(join(tmpdir(), "model-data-"));
  for (const name of providerFiles(dir)) {
    writeFileSync(join(staging, name), readFileSync(join(dir, name)));
  }
  return staging;
}

function restoreSnapshot(snapshotDir: string, destination: string): void {
  const before = new Set(providerFiles(snapshotDir));
  for (const name of providerFiles(destination)) {
    if (!before.has(name)) rmSync(join(destination, name), { force: true });
  }
  for (const name of before) {
    writeFileSync(join(destination, name), readFileSync(join(snapshotDir, name)));
  }
}

function runNpm(script: string): void {
  const result = spawnSync("npm", ["--prefix", join(ROOT, "packages", "ai"), "run", script], {
    stdio: "inherit",
    cwd: ROOT,
  });
  if (result.status !== 0) fail(`${script} failed - fix the error above and re-run`);
}

/** Clock is a parameter so the decision stays testable without the wall clock. */
export function staleness(
  generatedAt: string,
  now: number,
  options: Pick<Options, "maxAgeDays" | "warnDays">,
): { ageDays: number; level: "fresh" | "warn" | "over" } {
  const ageDays = Math.floor((now - Date.parse(generatedAt)) / MS_PER_DAY);
  if (options.maxAgeDays !== undefined && ageDays > options.maxAgeDays)
    return { ageDays, level: "over" };
  return { ageDays, level: ageDays > options.warnDays ? "warn" : "fresh" };
}

export type ModelDataAge = {
  generatedAt: string;
  ageDays: number;
  level: "fresh" | "warn" | "over";
};

/**
 * Offline age of the committed data, read from the manifest's own stamp.
 */
export function modelDataAge(
  now: number,
  options: Pick<Options, "maxAgeDays" | "warnDays"> = {
    maxAgeDays: undefined,
    warnDays: DEFAULT_WARN_DAYS,
  },
  manifestPath: string = MANIFEST,
): ModelDataAge | undefined {
  if (!existsSync(manifestPath)) return undefined;
  const stamp = readJsonObject(manifestPath)["generatedAt"];
  if (typeof stamp !== "string" || Number.isNaN(Date.parse(stamp))) return undefined;
  return { generatedAt: stamp, ...staleness(stamp, now, options) };
}

function report(options: Options): number {
  const age = modelDataAge(Date.now(), options);
  if (age === undefined) {
    fail("manifest has no readable generation timestamp - re-run with --refresh");
  }
  const { generatedAt, ageDays, level } = age;

  const files = providerFiles(DATA_DIR);
  let models = 0;
  for (const name of files) models += readCatalog(join(DATA_DIR, name)).size;

  console.log(`model-data: generated ${generatedAt} (${ageDays}d ago)`);
  console.log(`model-data: ${files.length} providers, ${models} models`);

  if (level === "over") {
    console.error(
      `model-data: data is ${ageDays}d old, over the ${options.maxAgeDays}d limit - run with --refresh`,
    );
    return 1;
  }
  if (level === "warn") {
    console.warn(`model-data: data is ${ageDays}d old - run with --refresh when a release is due`);
  }
  return 0;
}

function refresh(): number {
  const before = snapshot(DATA_DIR);
  const manifestBefore = existsSync(MANIFEST) ? readFileSync(MANIFEST) : undefined;
  try {
    // Always the --data-only hydration. A full `generate-models` also rewrites
    // the tracked provider shards and aggregator, which are upstream's files.
    runNpm("hydrate-model-data");
    runNpm("check:model-data");

    const deltas = compareCatalogs(before, DATA_DIR);
    if (deltas.length === 0) {
      restoreSnapshot(before, DATA_DIR);
      if (manifestBefore === undefined) rmSync(MANIFEST, { force: true });
      else writeFileSync(MANIFEST, manifestBefore);
      console.log("model-data: refreshed, no model changes");
      return 0;
    }
    let removed = 0;
    for (const delta of deltas) {
      removed += delta.removed.length;
      console.log(`\nmodel-data: ${delta.provider}`);
      if (delta.added.length > 0)
        console.log(`  added (${delta.added.length}): ${delta.added.join(", ")}`);
      if (delta.removed.length > 0)
        console.log(`  removed (${delta.removed.length}): ${delta.removed.join(", ")}`);
      if (delta.changed.length > 0)
        console.log(`  changed (${delta.changed.length}): ${delta.changed.join(", ")}`);
    }
    console.log(`\nmodel-data: refreshed ${deltas.length} providers`);
    if (removed > 0) {
      console.log(
        `model-data: ${removed} model ids disappeared - a pinned profile or script naming one now resolves to nothing`,
      );
    }
    console.log("model-data: review the diff, then run the ai package suite before committing");
    return 0;
  } finally {
    rmSync(before, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const options = readOptions(process.argv.slice(2));
  process.exitCode = options.refresh ? refresh() : report(options);
}
