import { type ThemeColor, rowBudget } from "@synthryn/sypi-coding-agent/extension-api";

import { fmtTokens, type UsageCategory, type UsageSnapshot } from "./usage.ts";

export const FULL_CELL = "█";
export const PART_CELL = "▓";
export const COMPACTED_CELL = "▒";
export const FREE_CELL = "░";
export const visibleRows = rowBudget;
export const PREVIEW_ENTRY_MAX_LINES = 14;
export const MAP_MIN_WIDTH = 48;
export const WIDE_MAP_MIN = 68;
export const WIDE_MAP_COLUMNS = 16;
export const MAP_GAP = 2;

export const USAGE_HINT =
  "↑↓/wheel move · pgup/pgdn page · enter/click preview · v cycle view · esc close";
export const PREVIEW_HINT = "↑↓/wheel scroll · pgup/pgdn page · esc back";

export function controlledBy(categoryId: string | undefined): string | undefined {
  switch (categoryId) {
    case "system-prompt":
      return "edit the profile in /settings → profiles";
    case "system-tools":
      return "builtin tools ship with the agent; toggle extension tools in /extensions";
    case "custom-tools":
      return "toggle extension tools in /extensions";
    case "mcp-tools":
      return "remove or disable servers in /settings → integrations";
    case "context-files":
      return "edit the listed files";
    case "skills":
      return "edit or remove the listed skill files";
    case "user-messages":
    case "agent-text":
    case "agent-thinking":
    case "agent-tool-calls":
    case "tool-output":
    case "extension-messages":
    case "compacted":
      return "start a fresh session to drop conversation tokens";
    default:
      return undefined;
  }
}

export type LegendRow =
  | { kind: "category"; category: UsageCategory; depth: number; rootId: string }
  | { kind: "free"; tokens: number };

export function categoryColor(categoryId: string | undefined): ThemeColor {
  switch (categoryId) {
    case "system-prompt":
    case "system-tools":
      return "mdHeading";
    case "custom-tools":
      return "accent";
    case "mcp-tools":
      return "mdLink";
    case "context-files":
      return "mdCodeBlock";
    case "skills":
      return "customMessageLabel";
    case "user-messages":
      return "syntaxString";
    case "agent-text":
      return "syntaxFunction";
    case "agent-thinking":
      return "thinkingHigh";
    case "agent-tool-calls":
      return "syntaxKeyword";
    case "tool-output":
      return "toolOutput";
    case "extension-messages":
      return "syntaxType";
    case "compacted":
      return "warning";
    default:
      return "muted";
  }
}

export function buildLegendRows(snapshot: UsageSnapshot): LegendRow[] {
  const rows: LegendRow[] = [];
  for (const category of snapshot.categories) {
    rows.push({ kind: "category", category, depth: 0, rootId: category.id });
    if (category.id !== "tool-output") continue;
    for (const child of category.children ?? []) {
      rows.push({ kind: "category", category: child, depth: 1, rootId: category.id });
    }
  }
  const window = snapshot.reported?.contextWindow;
  if (window !== undefined && window > 0) {
    rows.push({ kind: "free", tokens: Math.max(0, window - snapshot.estimatedTokens) });
  }
  return rows;
}

export function legendLabel(row: LegendRow): string {
  if (row.kind === "free") return "free space";
  return row.category.label;
}

export function legendMarker(row: LegendRow): string {
  if (row.kind === "free") return FREE_CELL;
  if (row.depth > 0) return "·";
  return row.rootId === "compacted" ? COMPACTED_CELL : FULL_CELL;
}

export function legendTokens(row: LegendRow): number {
  return row.kind === "free" ? row.tokens : row.category.tokens;
}

export function rowDepth(row: LegendRow): number {
  return row.kind === "category" ? row.depth : 0;
}

export function usageHeaderLine(snapshot: UsageSnapshot): string {
  const est = `≈${fmtTokens(snapshot.estimatedTokens)} itemised`;
  const reported = snapshot.reported;
  if (reported === undefined) return `context — ${est} (no usage data yet)`;
  if (reported.tokens === null) {
    return `context — ?/${fmtTokens(reported.contextWindow)} · ${est}`;
  }
  const percent = reported.percent === null ? "" : ` (${Math.round(reported.percent)}%)`;
  return `context — ${fmtTokens(reported.tokens)}/${fmtTokens(reported.contextWindow)}${percent} · ${est}`;
}
