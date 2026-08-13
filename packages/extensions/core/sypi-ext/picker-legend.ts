import { visibleWidth } from "@synthryn/sypi-tui";
import type { RowAction } from "./picker-support.ts";

const LEGEND_SEPARATOR = " · ";

interface LegendState {
  readonly mode: "browse" | "confirm" | "bulk-confirm" | "installing";
  readonly searching: boolean;
  readonly detailFocused?: boolean;
  readonly action: RowAction;
  readonly selectedCount?: number;
  readonly debugInstallAll?: boolean;
}

interface LegendKeys {
  readonly move: string;
  readonly confirm: string;
  readonly cancel: string;
}

function actionSegment(keys: LegendKeys, action: RowAction): string[] {
  if (action === "none") return [];
  return [`${keys.confirm} ${action === "remove" ? "removes" : "installs"}`];
}

/** Build the active legend from only the keys available in that board state. */
export function legendSegments(state: LegendState, keys: LegendKeys): string[] {
  if (state.mode === "installing") return [`installing - ${keys.cancel} cannot cancel`];
  if (state.mode === "confirm" || state.mode === "bulk-confirm") {
    return [`${keys.move} choose`, `${keys.confirm} confirms`, `${keys.cancel} back`];
  }
  if (state.searching) {
    return [
      `${keys.move} move`,
      "type to refine",
      "backspace edits",
      ...actionSegment(keys, state.action),
      `${keys.cancel} clears search`,
    ];
  }
  if (state.detailFocused === true) {
    return [`${keys.move} scroll`, "tab/hover list", `${keys.cancel} back`];
  }
  return [
    `${keys.move} move`,
    "type to search",
    "space mark",
    ...(state.debugInstallAll === true ? ["A install all (debug)"] : []),
    ...(state.selectedCount === undefined || state.selectedCount === 0
      ? []
      : [`i/I install ${state.selectedCount}`]),
    ...actionSegment(keys, state.action),
    `q/${keys.cancel} close`,
  ];
}

/** Wrap the active picker legend without hiding any of its key bindings. */
export function wrapLegend(segments: readonly string[], width: number): string[] {
  const limit = Math.max(1, width);
  const lines: string[] = [];
  let current = "";
  for (const segment of segments) {
    if (current === "") {
      current = segment;
      continue;
    }
    const candidate = `${current}${LEGEND_SEPARATOR}${segment}`;
    if (visibleWidth(candidate) > limit) {
      lines.push(current);
      current = segment;
    } else current = candidate;
  }
  if (current !== "") lines.push(current);
  return lines;
}
