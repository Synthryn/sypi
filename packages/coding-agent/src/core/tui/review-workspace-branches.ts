import {
  type PointerIntent,
  type RenderContext,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import type { ReviewBranch } from "../review-workspace.ts";
import type { ReviewWorkspaceTheme } from "./review-workspace.ts";

export interface BranchSelectorRows {
  readonly focus: "destination" | "source";
  readonly label: string;
  readonly query: string;
  readonly rows: readonly ReviewBranch[];
}

interface BranchSelectorRenderOptions {
  readonly width: number;
  readonly context: RenderContext | undefined;
  readonly destination: BranchSelectorRows;
  readonly source: BranchSelectorRows;
  readonly maxRows: number;
  readonly activeFocus: "destination" | "source" | "ticket" | "overview";
  readonly theme: ReviewWorkspaceTheme;
  readonly cursor: (focus: "destination" | "source") => number;
  readonly panel: (line: string, width: number) => string;
  readonly panelLines: (line: string, width: number) => string[];
  readonly onPointer: (
    focus: "destination" | "source",
    index: number,
    rows: readonly ReviewBranch[],
    intent: PointerIntent,
  ) => void;
}

const MIN_TWO_COLUMN_WIDTH = 54;

export function renderBranchSelectors(options: BranchSelectorRenderOptions): string[] {
  return options.width < MIN_TWO_COLUMN_WIDTH
    ? renderNarrow(options, options.destination, options.source)
    : renderColumns(options, options.destination, options.source);
}

function renderNarrow(
  options: BranchSelectorRenderOptions,
  destination: BranchSelectorRows,
  source: BranchSelectorRows,
): string[] {
  const active = options.activeFocus === "source" ? source : destination;
  const hidden = active.focus === "source" ? destination : source;
  return [
    options.theme.muted(`tab → ${hidden.label}`),
    ...renderSelector(options, active, options.width, 0, options.context?.offset(1)),
  ];
}

function renderColumns(
  options: BranchSelectorRenderOptions,
  destination: BranchSelectorRows,
  source: BranchSelectorRows,
): string[] {
  const leftWidth = Math.max(20, Math.floor((options.width - 3) / 2));
  const rightWidth = Math.max(20, options.width - leftWidth - 3);
  const left = renderSelector(options, destination, leftWidth, 0);
  const right = renderSelector(options, source, rightWidth, leftWidth + 3);
  const lines: string[] = [];
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const leftLine = left[index] ?? "";
    const rightLine = right[index] ?? "";
    lines.push(`${padVisible(leftLine, leftWidth)} │ ${rightLine}`);
  }
  return lines;
}

function renderSelector(
  options: BranchSelectorRenderOptions,
  selector: BranchSelectorRows,
  width: number,
  column: number,
  context: RenderContext | undefined = options.context,
): string[] {
  const active = options.activeFocus === selector.focus;
  const title = `${active ? "[" : " "}${selector.label}${active ? "]" : " "}  filter: ${selector.query || "all"}`;
  const lines = [options.panel(options.theme.muted(truncateToWidth(title, width, "")), width)];
  const shownLimit = Math.max(1, Math.floor(options.maxRows));
  if (selector.rows.length === 0) {
    const empty =
      selector.query === ""
        ? "no matching branches"
        : `no matching branches — backspace to clear "${selector.query}"`;
    lines.push(...options.panelLines(options.theme.warning(`  ${empty}`), width));
    return lines;
  }
  const itemLimit = Math.max(
    1,
    Math.min(selector.rows.length, selector.rows.length > shownLimit ? shownLimit - 1 : shownLimit),
  );
  const cursor = options.cursor(selector.focus);
  const start = Math.min(
    Math.max(0, cursor - itemLimit + 1),
    Math.max(0, selector.rows.length - itemLimit),
  );
  const shown = selector.rows.slice(start, start + itemLimit);
  for (const [offset, branch] of shown.entries()) {
    const index = start + offset;
    const selected = active && cursor === index;
    const mark = branch.default ? "base" : branch.current ? "head" : "    ";
    const text = truncateToWidth(`${selected ? ">" : " "} ${branch.ref}  ${mark}`, width, "");
    lines.push(options.panel(selected ? options.theme.selected(text) : text, width));
    context?.publish({
      id: `review-${selector.focus}-${branch.ref}`,
      column,
      row: lines.length - 1,
      width: Math.max(1, width),
      height: 1,
      activateOnRelease: true,
      handlePointer: (intent) => options.onPointer(selector.focus, index, selector.rows, intent),
    });
  }
  if (itemLimit < selector.rows.length) {
    lines.push(
      options.panel(
        options.theme.muted(`  ${start + 1}-${start + itemLimit} of ${selector.rows.length}`),
        width,
      ),
    );
  }
  return lines;
}

function padVisible(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}
