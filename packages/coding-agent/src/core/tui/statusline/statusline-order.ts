import { STATUSLINE_SEGMENT_IDS } from "./hud-render.ts";

export { STATUSLINE_SEGMENT_IDS };

/** Persisted marker for "show nothing". An empty or absent order already means
 *  "use the built-in default", so hiding the last segment needs a value of its
 *  own; the marker is not a segment id, so no segment renders for it. */
export const STATUSLINE_ORDER_NONE = "none";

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
  cost: "main + subagent cost",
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

export type StatuslinePresetId = "compact" | "balanced" | "full";

export interface StatuslinePreset {
  readonly id: StatuslinePresetId;
  readonly label: string;
  readonly description: string;
  readonly order: readonly string[];
}

const STATUSLINE_PRESETS: readonly StatuslinePreset[] = [
  {
    id: "compact",
    label: "compact",
    description: "model, context, workspace, and session basics",
    order: ["model", "context", "branch", "profile", "cost", "tokens", "elapsed"],
  },
  {
    id: "balanced",
    label: "balanced",
    description: "the useful daily readout",
    order: [
      "model",
      "context",
      "branch",
      "profile",
      "agent",
      "agentsPill",
      "cost",
      "cache",
      "tokens",
      "usage",
      "elapsed",
      "dir",
      "plan",
    ],
  },
  {
    id: "full",
    label: "full",
    description: "every available segment",
    order: STATUSLINE_SEGMENT_IDS,
  },
];

/** Presets give the settings editor a useful starting point before fine tuning. */
export function statuslinePresets(): readonly StatuslinePreset[] {
  return STATUSLINE_PRESETS;
}

/** Return a fresh order so an editor cannot mutate the shared preset. */
export function statuslinePresetOrder(id: StatuslinePresetId): string[] {
  return [...(STATUSLINE_PRESETS.find((preset) => preset.id === id)?.order ?? [])];
}

/** Display spelling for the editor's name column, for the two ids whose
 *  persisted camelCase form (`usageLimit`, `agentsPill`) would otherwise be
 *  the only camelCase entries beside single-word ids like `blocked` and
 *  `model`. The id itself is the stable persisted key — used for storage,
 *  lookups, and every non-display comparison — and is untouched by this map;
 *  renaming the ids would mean migrating every profile's saved `order` array,
 *  so display-only substitution is the safer fix. Ids without an entry here
 *  render as themselves. */
const STATUSLINE_SEGMENT_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  usageLimit: "usage-limit",
  agentsPill: "agents-pill",
};

/** The name shown in the order editor's name column; falls back to the id
 *  itself for the segments that need no rewrite. */
export function statuslineSegmentDisplayName(id: string): string {
  return STATUSLINE_SEGMENT_DISPLAY_NAMES[id] ?? id;
}

/** One editor category: segments bucketed by what they report. */
export interface StatuslineSegmentGroup {
  /** Stable key, used by pointer region ids and tests. */
  readonly id: string;
  /** Heading shown above the group's rows. */
  readonly label: string;
  /** Member segment ids, in the order the group lists them. */
  readonly ids: readonly string[];
}

/** Editor categories, by what each segment reports rather than by id order.
 *  Grouping is presentation only: the persisted whitelist stays a flat id list,
 *  and a segment's category never constrains where it sits in that list. */
const SEGMENT_GROUPS: readonly StatuslineSegmentGroup[] = [
  { id: "model", label: "model & speed", ids: ["model", "tps", "tempo", "latency"] },
  { id: "context", label: "context & tokens", ids: ["context", "tokens", "cache"] },
  { id: "cost", label: "cost & limits", ids: ["cost", "usage", "usageLimit", "blocked"] },
  { id: "workspace", label: "workspace & git", ids: ["dir", "branch", "follow"] },
  {
    id: "session",
    label: "session & agents",
    ids: ["profile", "elapsed", "goal", "plan", "agent", "agentsPill", "egress"],
  },
];

/** The categories the editor lists, covering every configurable segment exactly
 *  once. A segment added to the HUD without a category lands in a trailing
 *  `other` group rather than disappearing from the editor. */
export function statuslineSegmentGroups(): readonly StatuslineSegmentGroup[] {
  const grouped = new Set(SEGMENT_GROUPS.flatMap((group) => group.ids));
  const ungrouped = STATUSLINE_SEGMENT_IDS.filter((id) => !grouped.has(id));
  const known = SEGMENT_GROUPS.map((group) => ({
    ...group,
    ids: group.ids.filter((id) => STATUSLINE_SEGMENT_IDS.includes(id)),
  })).filter((group) => group.ids.length > 0);
  return ungrouped.length === 0
    ? known
    : [...known, { id: "other", label: "other", ids: ungrouped }];
}

/** The order the HUD actually renders: the profile whitelist when it lists any
 *  known segment, else the built-in default (an empty or absent order is the default).
 *  Unknown ids and duplicates are dropped (first occurrence wins), so an editor
 *  session never carries them forward — including {@link STATUSLINE_ORDER_NONE},
 *  which is why an order of just the marker renders no segments at all. */
export function effectiveStatuslineOrder(order: readonly string[] | undefined): readonly string[] {
  if (order === undefined || order.length === 0) return STATUSLINE_SEGMENT_IDS;
  return cleanOrder(order);
}

/** Known segment ids only, first occurrence wins. The parse side and the
 *  persist side share this so a whitelist rule can never apply to one of them
 *  and not the other; they differ only in what an empty result means. */
function cleanOrder(order: readonly string[]): string[] {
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

/** The order as it is persisted. A whitelist that asks for nothing keeps
 *  {@link STATUSLINE_ORDER_NONE}: writing the bare `[]` it would otherwise
 *  become means "default", i.e. every segment. */
export function sanitizeStatuslineOrder(order: readonly string[]): string[] {
  const clean = cleanOrder(order);
  if (clean.length === 0 && order.includes(STATUSLINE_ORDER_NONE)) {
    return [STATUSLINE_ORDER_NONE];
  }
  return clean;
}
