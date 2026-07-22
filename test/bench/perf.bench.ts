/**
 * test/bench/perf.bench — startup + render micro-benchmarks (T-356), the
 * BEFORE baseline for the perf epic (T-351..T-355). Reuses `test/bench`'s
 * structure (T-318): own measurement modules + a markdown/JSON table printed
 * to stdout, real wall-clock timing, warmup discarded, median of N reported
 * with variance — never a fabricated number. Runs through vitest for the
 * same reason `bench.bench.ts` does (its own config; matched by the
 * `test/bench/**\/*.bench.ts` glob, so `npm run bench` picks it up
 * automatically) and is NEVER part of `npm run check` (`vitest.config.ts`
 * only collects `*.test.ts`).
 *
 * Four benchmarks, one row (or one row per case) each:
 *  1. cold core-barrel import wall-time, fresh process per sample (T-351).
 *  2. per-heavy-ext session_start wall-time: subagents/permissions/profile/
 *     statusline, load + fire, fresh temp PI_CODING_AGENT_DIR (T-355/T-353).
 *  3. buildState-equivalent render cost over a synthetic 500-entry session
 *     (T-353).
 *  4. loadRuleset/readProfile hot-call cost, µs/call (T-352).
 *
 * The after-numbers are a re-run of this same file once the other perf
 * tickets merge — nothing here needs to change for that comparison.
 */
import { expect, test } from "vitest";
import { coldImportSamples } from "./perf/cold-import.ts";
import { type BenchRow, summarize, toMarkdownTable } from "./perf/format.ts";
import { hotCallSamples } from "./perf/hot-calls.ts";
import { renderSamples } from "./perf/render.ts";
import { sessionStartSamples } from "./perf/session-start.ts";

const RENDER_ENTRY_COUNT = 500;

test("perf epic micro-benchmarks (baseline)", { timeout: 5 * 60_000 }, async () => {
  const rows: BenchRow[] = [];

  // 1. cold core-barrel import (T-351) — fresh process per sample.
  const coldImport = coldImportSamples(8, 2);
  rows.push({
    label: "cold import core/index.ts",
    unit: "ms",
    stats: summarize(coldImport),
    note: "fresh process/sample, via tsx (esbuild) as a jiti proxy",
  });

  // 2. per-heavy-ext session_start (T-355/T-353) — fresh temp agent dir per trial.
  const extSamples = await sessionStartSamples(6, 1);
  for (const [name, timing] of extSamples) {
    rows.push({
      label: `${name} load()`,
      unit: "ms",
      stats: summarize(timing.load),
      note: "entry.ts gate-before-import stub, cold temp agent dir",
    });
    rows.push({
      label: `${name} session_start`,
      unit: "ms",
      stats: summarize(timing.sessionStart),
      note: "first-ever session (seeders write-if-absent, worst case)",
    });
  }

  // 3. buildState-equivalent render cost over a large synthetic session (T-353).
  const render = renderSamples(30, RENDER_ENTRY_COUNT, 5);
  rows.push({
    label: `statusline entry-scan + renderHud (${RENDER_ENTRY_COUNT} entries)`,
    unit: "ms",
    stats: summarize(render.samples),
    note: "sessionTotals/sessionCost/cacheHitPercent/readActiveAgent/readSubagentTps/readFuckit/readUltracode/readThinkingLevel + renderHud",
  });

  // 4. loadRuleset / readProfile hot-call cost (T-352) — µs/call.
  const hotCalls = hotCallSamples(2000, 15, 2);
  rows.push({
    label: "loadRuleset(name)",
    unit: "µs/call",
    stats: summarize(hotCalls.loadRulesetUsPerCall),
    note: "30-rule ruleset, uncached readFileSync+JSONL parse per call",
  });
  rows.push({
    label: "readProfile(name)",
    unit: "µs/call",
    stats: summarize(hotCalls.readProfileUsPerCall),
    note: "readFileSync+JSON.parse+Typebox Check per call",
  });

  process.stdout.write(`\n${toMarkdownTable(rows)}\n`);

  // Sanity, not a perf gate: every row measured something real and finite.
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.stats.n).toBeGreaterThan(0);
    expect(Number.isFinite(row.stats.median)).toBe(true);
    expect(row.stats.median).toBeGreaterThanOrEqual(0);
  }
});
