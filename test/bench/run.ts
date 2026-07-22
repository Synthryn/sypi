/**
 * test/bench/run — the benchmark driver library (T-318).
 *
 * Runs a fixed set of canned tasks (`tasks.ts`) against a set of agent CLIs
 * (`harnesses.ts`) through the binary-agnostic pty rig the e2e user tier already
 * ships, recording time-to-first-paint, keystroke→first-response, wall-clock to
 * task-done, and any token/cost the harness surfaces (`runner.ts`).
 *
 * It is executed through vitest (`npm run bench` → `vitest.bench.config.ts` +
 * `bench.bench.ts`), NOT tsx: the pty driver imports `@xterm/headless`, whose
 * only `exports`-less entry is a CJS UMD bundle Node's ESM loader can't take a
 * named import from — vite's resolver (which vitest uses, and the whole e2e user
 * tier already depends on) picks the package's ESM build instead. Reusing that
 * runtime keeps the bench dependency-free. Options come from env vars because
 * vitest owns the CLI argv (see `argsFromEnv`). Opt-in infra — NOT part of
 * `npm run check`.
 *
 * Output uses process.stdout/stderr directly (not console) so the JSON stream on
 * stdout stays clean while progress goes to stderr — and so the `no-console`
 * lint rule (on outside `scripts/`) is satisfied without an override.
 */
import { type BenchHarness, HARNESSES } from "./harnesses.ts";
import { toJson, toMarkdown } from "./report.ts";
import { type BenchResult, runOne } from "./runner.ts";
import { BENCH_TASKS } from "./tasks.ts";

export interface Args {
  /** Include live harnesses (real Pi / opencode / claude) that are available. */
  readonly live: boolean;
  /** Emit JSON instead of the markdown table. */
  readonly json: boolean;
  /** Samples per (harness, task) for variance. */
  readonly repeat: number;
}

/**
 * Derive options from the environment (vitest owns process.argv):
 *   BENCH_LIVE=1   include live harnesses      BENCH_JSON=1     JSON output
 *   BENCH_REPEAT=N samples per (harness, task)
 */
export function argsFromEnv(env: Readonly<Record<string, string | undefined>>): Args {
  const repeatRaw = env["BENCH_REPEAT"];
  const repeat = repeatRaw === undefined ? 1 : Number(repeatRaw);
  if (!Number.isInteger(repeat) || repeat < 1) {
    throw new Error(`BENCH_REPEAT must be a positive integer, got ${JSON.stringify(repeatRaw)}`);
  }
  return { live: env["BENCH_LIVE"] === "1", json: env["BENCH_JSON"] === "1", repeat };
}

function progress(text: string): void {
  process.stderr.write(`${text}\n`);
}

/** Select the harnesses to run: mock always; live only under `live` + available. */
export function selectHarnesses(live: boolean): readonly BenchHarness[] {
  const chosen: BenchHarness[] = [];
  for (const harness of HARNESSES) {
    if (harness.mode === "mock") {
      chosen.push(harness);
      continue;
    }
    if (!live) {
      progress(`skip ${harness.name}: live harness (set BENCH_LIVE=1 to include)`);
      continue;
    }
    const avail = harness.available();
    if (!avail.ok) {
      progress(`skip ${harness.name}: ${avail.reason ?? "unavailable"}`);
      continue;
    }
    chosen.push(harness);
  }
  return chosen;
}

/** Run the full (harness × task × repeat) matrix, returning every timed result. */
export async function runBench(args: Args): Promise<BenchResult[]> {
  const harnesses = selectHarnesses(args.live);
  const results: BenchResult[] = [];
  for (const harness of harnesses) {
    for (const task of BENCH_TASKS) {
      for (let rep = 0; rep < args.repeat; rep += 1) {
        const tag = args.repeat > 1 ? `${task.id}#${rep + 1}` : task.id;
        progress(`run ${harness.name} / ${tag} ...`);
        const result = await runOne(harness, task);
        results.push(args.repeat > 1 ? { ...result, task: tag } : result);
        progress(
          result.ok
            ? `  ok  ttfp=${result.ttfpMs}ms wall=${result.wallMs}ms`
            : `  FAIL ${result.error ?? ""}`,
        );
      }
    }
  }
  return results;
}

/** Render the collected results as markdown (default) or JSON. */
export function render(results: readonly BenchResult[], json: boolean): string {
  return json ? toJson(results) : toMarkdown(results);
}
