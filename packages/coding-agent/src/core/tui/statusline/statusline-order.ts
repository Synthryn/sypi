import { STATUSLINE_SEGMENT_IDS } from "./hud-render.ts";

/** The 21 configurable segment ids in canonical (line-1 then line-2) order. */
export const STATUSLINE_ORDER_IDS: readonly string[] = STATUSLINE_SEGMENT_IDS;

/** Plain labels for the settings editor rows (segment ids stay the stable key). */
export const STATUSLINE_SEGMENT_LABELS: Readonly<Record<string, string>> = {
  blocked: "usage backoff timer",
  model: "current model",
  context: "context fill",
  usageLimit: "usage peak",
  tps: "tokens per second",
  follow: "active file",
  branch: "branch and diff",
  profile: "profile name",
  agent: "active subagent",
  agentsPill: "subagents pill",
  cost: "session cost",
  cache: "cache hit rate",
  tokens: "token totals",
  latency: "turn latency",
  egress: "egress hosts",
  usage: "usage windows",
  elapsed: "elapsed time",
  tempo: "tempo readout",
  goal: "current goal",
  dir: "working directory",
  plan: "plan (read-only) mode",
};

/** The order the HUD actually renders: the profile whitelist when it lists any
 *  known segment, else the built-in default (T-887: empty/absent = default).
 *  Unknown ids and duplicates are dropped (first occurrence wins), so an editor
 *  session never carries them forward. */
export function effectiveStatuslineOrder(order: readonly string[] | undefined): readonly string[] {
  if (order === undefined || order.length === 0) return STATUSLINE_ORDER_IDS;
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const id of order) {
    if (!STATUSLINE_SEGMENT_IDS.includes(id) || seen.has(id)) continue;
    seen.add(id);
    clean.push(id);
  }
  return clean;
}

/** Toggle a segment's membership: remove when listed, append at the end when not. */
export function toggleStatuslineSegment(order: readonly string[], id: string): string[] {
  if (order.includes(id)) return order.filter((candidate) => candidate !== id);
  return [...order, id];
}

/** Move a listed segment one slot earlier (-1) or later (+1); no-op at the edge. */
export function moveStatuslineSegment(
  order: readonly string[],
  id: string,
  delta: -1 | 1,
): string[] {
  const index = order.indexOf(id);
  if (index === -1) return [...order];
  const target = index + delta;
  if (target < 0 || target >= order.length) return [...order];
  const next = [...order];
  next[index] = next[target] ?? id;
  next[target] = id;
  return next;
}

/** Only known segment ids, first occurrence wins (mirrors the parse-side rule). */
export function sanitizeStatuslineOrder(order: readonly string[]): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const id of order) {
    if (!STATUSLINE_SEGMENT_IDS.includes(id) || seen.has(id)) continue;
    seen.add(id);
    clean.push(id);
  }
  return clean;
}
