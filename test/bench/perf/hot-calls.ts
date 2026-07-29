/**
 * test/bench/perf/hot-calls — µs/call cost of `loadRuleset` (core/perm-client,
 * re-read+re-parsed on EVERY tool_call) and `readProfile` (core/profile,
 * re-read+re-parsed+Typebox-checked on every one of its 61 call sites).
 * Both currently do a synchronous `readFileSync` + JSON.parse (+ schema
 * Check for readProfile) with no cache, so this times the repeated,
 * uncached, on-disk cost a future cache is meant to collapse.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRuleset, writeRuleset } from "../../../core/perm-client.ts";
import { readProfile, writeProfile } from "../../../core/profile.ts";

const RULESET_NAME = "bench";
const PROFILE_NAME = "bench";

/** A realistically-sized ruleset (mixed tool/command/path rules) to parse per call. */
function seedRuleset(): void {
  const rules = Array.from({ length: 30 }, (_, i) => {
    const bucket = i % 3;
    if (bucket === 0) return { action: "allow" as const, tool: `tool-${i}` };
    if (bucket === 1) return { action: "deny" as const, command: `rm -rf /some/path-${i}/*` };
    return { action: "ask" as const, path: `**/secret-${i}/**` };
  });
  writeRuleset(RULESET_NAME, rules);
}

function seedProfile(): void {
  writeProfile({ name: PROFILE_NAME });
}

function timeLoop(run: () => void, calls: number): number {
  const t0 = performance.now();
  for (let i = 0; i < calls; i += 1) run();
  return performance.now() - t0;
}

export interface HotCallSampleSet {
  readonly loadRulesetUsPerCall: number[];
  readonly readProfileUsPerCall: number[];
}

/**
 * Run `trials` batches of `callsPerTrial` calls each (plus `warmup` batches
 * discarded first), converting each batch's total wall-time into µs/call.
 */
export function hotCallSamples(
  callsPerTrial: number,
  trials: number,
  warmup: number = 1,
): HotCallSampleSet {
  const home = mkdtempSync(join(tmpdir(), "sypi-perf-hotcall-"));
  process.env["PI_CODING_AGENT_DIR"] = home;
  try {
    seedRuleset();
    seedProfile();

    const runLoadRuleset = (): void => {
      loadRuleset(RULESET_NAME);
    };
    const runReadProfile = (): void => {
      readProfile(PROFILE_NAME);
    };

    for (let i = 0; i < warmup; i += 1) {
      timeLoop(runLoadRuleset, callsPerTrial);
      timeLoop(runReadProfile, callsPerTrial);
    }

    const loadRulesetUsPerCall: number[] = [];
    const readProfileUsPerCall: number[] = [];
    for (let i = 0; i < trials; i += 1) {
      loadRulesetUsPerCall.push((timeLoop(runLoadRuleset, callsPerTrial) / callsPerTrial) * 1000);
    }
    for (let i = 0; i < trials; i += 1) {
      readProfileUsPerCall.push((timeLoop(runReadProfile, callsPerTrial) / callsPerTrial) * 1000);
    }
    return { loadRulesetUsPerCall, readProfileUsPerCall };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
