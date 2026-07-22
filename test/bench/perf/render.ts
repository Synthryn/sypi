/**
 * test/bench/perf/render — buildState/statusline render cost over a large
 * synthetic `getEntries()` (T-353's target: R2 in the perf recon — buildState
 * does 7+ full O(n) `getEntries()` scans per refresh).
 *
 * `jardopi-statusline`'s `buildState` itself is not exported (and this
 * ticket's scope is test/bench files only, so it cannot be exported for the
 * occasion). This instead times the exact exported entry-scanning functions
 * `buildState` calls (`sessionTotals`, `sessionCost`, `cacheHitPercent`,
 * `readActiveAgent`, `readSubagentTps`, `readFuckit`, `readUltracode`,
 * `readThinkingLevel` — every one of buildState's scans except the internal,
 * unexported `readActiveGoal`, which shares `readActiveAgent`'s O(n)
 * reverse-scan shape) plus the pure `renderHud` render pass, over a synthetic
 * session of the requested size. Honest proxy for "render cost over a large
 * getEntries()", built only from already-exported symbols.
 */
import { cacheHitPercent, sessionCost, sessionTotals } from "../../../core/index.ts";
import {
  type HudState,
  readActiveAgent,
  readFuckit,
  readSubagentTps,
  readThinkingLevel,
  readUltracode,
  renderHud,
} from "../../../extensions/jardopi-statusline/index.ts";

/**
 * A synthetic session of `n` entries: activity markers (fuckit/ultracode/
 * active-agent/thinking-level/subagent-heartbeat) planted EARLY, then filled
 * with ordinary message/tool entries — the realistic worst case for the
 * reverse "latest wins" scans (readActiveAgent et al.), which must walk
 * almost the full array to find their match, same as a long-running session
 * where those flags were set once near the start.
 */
function syntheticEntries(n: number): unknown[] {
  const entries: unknown[] = [
    { type: "custom", customType: "jardopi.fuckit", data: { bypass: true } },
    { type: "custom", customType: "jardopi.ultracode", data: { on: true } },
    { type: "custom", customType: "jardopi.subagents.active", data: { name: "reviewer" } },
    { type: "thinking_level_change", thinkingLevel: "high" },
    {
      type: "custom",
      customType: "jardopi.subagents.usage",
      data: { at: Date.now(), tokensLast10s: 120, active: 2 },
    },
  ];
  while (entries.length < n) {
    const i = entries.length;
    const bucket = i % 3;
    if (bucket === 0) {
      entries.push({
        type: "message",
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-test",
          usage: {
            input: 500 + i,
            output: 200 + i,
            cacheRead: 100,
            cacheWrite: 10,
            cost: { total: 0.001 * i },
          },
        },
      });
    } else if (bucket === 1) {
      entries.push({ type: "message", message: { role: "user", content: `turn ${i}` } });
    } else {
      entries.push({ type: "tool_call", toolName: "read", input: { path: `file-${i}.ts` } });
    }
  }
  return entries;
}

/** No OAuth turns in the synthetic session — every message counts toward cost. */
const isOAuth = (): boolean => false;

/** One buildState-equivalent pass: every entry scan + the pure render. */
function runOnce(entries: readonly unknown[], now: number): void {
  const totals = sessionTotals(entries);
  sessionCost(entries, isOAuth);
  cacheHitPercent(totals);
  readActiveAgent(entries);
  readSubagentTps(entries, now);
  readFuckit(entries);
  readUltracode(entries);
  readThinkingLevel(entries);
  const state: HudState = {
    modelName: "Claude",
    profile: "personal",
    dir: "~/proj",
    usage: [],
    ...(totals !== undefined
      ? { tokensUp: totals.input + totals.cacheRead, tokensDown: totals.output }
      : {}),
  };
  renderHud(state, now, 240);
}

/** Run `n` timed passes (plus `warmup` discarded first) over a synthetic session of `entryCount`. */
export function renderSamples(
  n: number,
  entryCount: number,
  warmup: number = 3,
): { samples: number[]; entryCount: number } {
  const entries = syntheticEntries(entryCount);
  const now = Date.now();
  for (let i = 0; i < warmup; i += 1) runOnce(entries, now);
  const samples: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const t0 = performance.now();
    runOnce(entries, now);
    samples.push(performance.now() - t0);
  }
  return { samples, entryCount };
}
