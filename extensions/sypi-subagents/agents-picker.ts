/**
 * sypi-subagents/agents-picker — the two-pane `/agents` roster board.
 *
 * Left: the agent selector list (the only interactive side). Right: a
 * persistent info pane for the selected agent — description, fallback,
 * model, effort, tools, source — the settings-style split the old
 * hover-details block became. The pane tracks the list selection at render
 * time, so keyboard moves and pointer hovers repaint it alike. On narrow
 * terminals the split collapses to a stacked list-then-pane layout.
 */
import { keyValue, span, type Foreground, type KeyValueRow } from "@synthryn/sypi-coding-agent";
import type { AgentAction } from "@synthryn/sypi-coding-agent";
import {
  SelectList,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type SelectItem,
  type SelectListTheme,
} from "@synthryn/sypi-tui";

/** Read-only facts the right pane shows for one agent. */
export interface AgentPaneFacts {
  readonly name: string;
  readonly description: string;
  readonly fallback: string;
  readonly model: string;
  readonly effort: string;
  readonly tools: string;
  readonly source: string;
}

/** Below this the split collapses to a stacked list-then-pane layout. */
const SPLIT_MIN_COLUMNS = 52;
const SIDEBAR_MIN_COLUMNS = 22;
const SIDEBAR_MAX_COLUMNS = 34;
const DIVIDER = " │ ";
const PANE_LABEL = "agents";

export interface AgentSplitPickerOptions {
  readonly items: SelectItem[];
  readonly listTheme: SelectListTheme;
  /** Theme-bound foreground painter for the pane rows (real or test stub). */
  readonly fg: Foreground;
  /** Per-agent pane facts, keyed by agent name. */
  readonly facts: ReadonlyMap<string, AgentPaneFacts>;
  readonly done: (action: AgentAction | undefined) => void;
}

function padVisible(value: string, width: number): string {
  return value + " ".repeat(Math.max(0, width - visibleWidth(value)));
}

/**
 * Two-pane agent roster picker: enter "becomes" the hovered agent, `b`
 * spawns it as a background task, `e` edits its role. Esc cancels. The
 * right pane renders the hovered agent's settings — persistent, not hover.
 */
export function createAgentSplitPicker(options: AgentSplitPickerOptions): Component {
  const { items, listTheme, fg, facts, done } = options;
  const list = new SelectList(items, 12, listTheme);
  list.onSelect = (item): void => done({ kind: "use", name: item.value });
  list.onCancel = (): void => done(undefined);

  const selectedName = (): string => list.getSelectedItem()?.value ?? "";

  /** The right-pane lines for the currently-selected agent, at `width`. */
  const paneLines = (width: number): string[] => {
    const fact = facts.get(selectedName());
    if (fact === undefined) return [""];
    const rows: KeyValueRow[] = [
      { label: span("dim", "fallback"), value: span("dim", fact.fallback) },
      { label: span("dim", "model"), value: span("dim", fact.model) },
      { label: span("dim", "effort"), value: span("dim", fact.effort) },
      { label: span("dim", "tools"), value: span("dim", fact.tools) },
      { label: span("dim", "source"), value: span("dim", fact.source) },
    ];
    return [
      fg("accent", truncateToWidth(fact.name, width, "")),
      ...wrapTextWithAnsi(fg("muted", fact.description), width),
      "",
      ...keyValue(rows, fg, { gap: 1 })(width),
    ];
  };

  const renderSplit = (columns: number): string[] => {
    const sidebar = Math.min(
      SIDEBAR_MAX_COLUMNS,
      Math.max(SIDEBAR_MIN_COLUMNS, Math.floor(columns * 0.38)),
    );
    const right = Math.max(1, columns - sidebar - visibleWidth(DIVIDER));
    const listLines = list.render(sidebar);
    const pane = paneLines(right);
    const rows = Math.max(listLines.length, pane.length);
    const label = `${padVisible(fg("accent", PANE_LABEL), sidebar)}${DIVIDER}${fg(
      "dim",
      truncateToWidth(selectedName() === "" ? "details" : selectedName(), right, ""),
    )}`;
    const body: string[] = [];
    for (let index = 0; index < rows; index += 1) {
      body.push(`${padVisible(listLines[index] ?? "", sidebar)}${DIVIDER}${pane[index] ?? ""}`);
    }
    return [label, ...body];
  };

  const renderStacked = (columns: number): string[] => [
    ...list.render(columns),
    "",
    ...paneLines(columns),
  ];

  return {
    render(width: number): string[] {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      return columns < SPLIT_MIN_COLUMNS ? renderStacked(columns) : renderSplit(columns);
    },
    handleInput(data: string): void {
      if (data === "b" || data === "e") {
        const item = list.getSelectedItem();
        if (item !== null) done({ kind: data === "b" ? "task" : "edit", name: item.value });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}
