import {
  type Component,
  getKeybindings,
  type RenderContext,
  type SelectListTheme,
} from "@synthryn/sypi-tui";
import type { ThemeColor } from "../modes/interactive/theme/theme.ts";
import { statusColor as color, statusGlyph as glyph } from "./subagent-activity-strip.ts";
import type { SubagentMergeResult, SubagentStatus } from "./subagent-facade.ts";
import {
  actionLines,
  clampOffset,
  personaLine,
  POINTER_BACK,
  POINTER_MERGE,
  POINTER_PRUNE,
  POINTER_RENAME,
  POINTER_REORDER_DOWN,
  POINTER_REORDER_UP,
  POINTER_STOP,
  READ_WINDOW,
  renderSubagentMonitorDetail,
  subagentMonitorOutput,
  tableItemIndex,
  wrap,
} from "./subagent-monitor-view.ts";
import { AsyncStateView, type AsyncState } from "./tui/async-state.ts";
import { rule } from "./tui/frame.ts";
import { legendLine } from "./tui/legend.ts";
import type { Binding } from "./tui/list-surface-event.ts";
import { Table } from "./tui/table.ts";
import { clampLines } from "./tui/width.ts";

const MAX_VISIBLE = 8;
const TICK_MS = 500;
const SEPARATOR_WIDTH = 48;
const KEY_ESC = "\u001b";
const KEY_UP = "\u001b[A";
const KEY_DOWN = "\u001b[B";
const KEY_PAGE_UP = "\u001b[5~";
const KEY_PAGE_DOWN = "\u001b[6~";
const KEY_SHIFT_UP = "\u001b[1;2A";
const KEY_SHIFT_DOWN = "\u001b[1;2B";

const MONITOR_BINDINGS: readonly Binding[] = [
  {
    kind: "move",
    capability: "cursor",
    keys: [
      [KEY_UP, -1],
      [KEY_DOWN, 1],
    ],
    keyHint: "↑↓",
    pointers: ["wheel", "hover"],
    pointerHint: "wheel/hover",
    action: "",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [["\r", 0]],
    keyHint: "enter",
    pointers: ["click"],
    pointerHint: "click",
    action: "expand",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [["r", 0]],
    keyHint: "r",
    pointers: ["click"],
    pointerHint: "",
    action: "rename",
  },
  {
    kind: "move",
    capability: "cursor",
    keys: [
      [KEY_SHIFT_UP, -1],
      [KEY_SHIFT_DOWN, 1],
    ],
    keyHint: "shift+↑↓",
    pointers: ["click"],
    pointerHint: "",
    action: "move",
  },
  {
    kind: "cancel",
    capability: "dismiss",
    keys: [
      ["q", 0],
      [KEY_ESC, 0],
    ],
    keyHint: "q/esc",
    pointers: ["outside"],
    pointerHint: "",
    action: "close",
  },
];

const MONITOR_READ_BINDINGS: readonly Binding[] = [
  {
    kind: "move",
    capability: "cursor",
    keys: [
      [KEY_UP, -1],
      [KEY_DOWN, 1],
    ],
    keyHint: "↑↓",
    pointers: ["wheel"],
    pointerHint: "wheel",
    action: "scroll",
  },
  {
    kind: "cancel",
    capability: "dismiss",
    keys: [[KEY_ESC, 0]],
    keyHint: "esc",
    pointers: ["click"],
    pointerHint: "click",
    action: "collapse",
  },
];

export type SubagentMonitorStatus = SubagentStatus;

/** Package-owned read model for a live subagent monitor. */
export interface SubagentMonitorRecord {
  readonly id: string;
  readonly name: string;
  readonly task: string;
  readonly status: SubagentMonitorStatus;
  readonly startedAt: number;
  readonly latestActivity?: string;
  readonly tool?: string;
  readonly toolCalls?: number;
  readonly lastActivityAt?: number;
  readonly finishedAt?: number;
  readonly tail?: readonly string[];
  readonly result?: string;
}

export type SubagentMonitorForeground = (color: ThemeColor, text: string) => string;

export interface SubagentMonitorDeps {
  readonly records: readonly SubagentMonitorRecord[];
  /** Persona for the foreground turn; it always leads the monitor. */
  readonly currentPersona?: () => string | undefined;
  readonly status: (id: string) => SubagentMonitorRecord | undefined;
  readonly now: () => number;
  readonly cancel: (id: string) => void;
  readonly merge?: (id: string) => Promise<SubagentMergeResult>;
  readonly prune?: (id: string) => Promise<SubagentMergeResult>;
  /** Move a live run by one row in the shared workspace. */
  readonly reorder?: (id: string, direction: -1 | 1) => SubagentMergeResult;
  /** Prompt for then apply a live-run label. */
  readonly rename?: (id: string) => Promise<SubagentMergeResult>;
  readonly settings?: (name: string) => string | undefined;
  /** Refresh interval for the live board; bounded by the settings parser. */
  readonly refreshMs?: number;
  readonly fg: SubagentMonitorForeground;
  readonly listTheme: SelectListTheme;
  readonly requestRender: () => void;
  readonly done: (result: undefined) => void;
}

export interface SubagentMonitorComponent extends Component {
  dispose(): void;
  readonly mouseTarget: {
    hitTest(row: number): number | undefined;
    scrollBy(delta: number): void;
    hover(index: number): void;
    activate(index: number): void;
  };
}

export const SUBAGENT_MONITOR_HINT = legendLine(MONITOR_BINDINGS, 100);
export const SUBAGENT_MONITOR_READ_HINT = legendLine(MONITOR_READ_BINDINGS, 100);

export { renderSubagentMonitorDetail, subagentMonitorOutput };

/**
 * Shared monitor interaction owner. Keyboard and pointer change same selection
 * then call same drill-in operation, so neither input path has hidden behavior.
 */
export function createSubagentMonitor(deps: SubagentMonitorDeps): SubagentMonitorComponent {
  let orderedIds = deps.records.map((record) => record.id);
  let selected = 0;
  let readMode = false;
  let scroll = 0;
  let actionVisible = false;
  let pointerActions = new Map<number, number>();
  let visibleListRows = MAX_VISIBLE;
  const rows = (): SubagentMonitorRecord[] => {
    const known = new Map(deps.records.map((record) => [record.id, record]));
    orderedIds = orderedIds.filter((id) => known.has(id));
    for (const record of deps.records)
      if (!orderedIds.includes(record.id)) orderedIds.push(record.id);
    return orderedIds.flatMap((id) => {
      const record = deps.status(id) ?? known.get(id);
      return record === undefined ? [] : [record];
    });
  };
  const table = new Table<SubagentMonitorRecord>({
    columns: [
      { id: "name", header: "agent", render: (record) => record.name, size: 24 },
      { id: "task", header: "task", render: (record) => record.task, size: "grow" },
    ],
    rows: rows(),
    initialIndex: selected,
    showHeader: false,
    gap: 0,
    legend: false,
    emptyState: "no subagents this session",
    theme: {
      selected: deps.listTheme.selectedText,
      muted: deps.listTheme.noMatch,
    },
    onSelectionChange: (selection): void => {
      selected = selection.index;
    },
    onSelect: (): void => openSelected(),
    onCancel: (): void => deps.done(undefined),
  });
  const actionState = new AsyncStateView<string>({
    state: { status: "idle" },
    renderSuccess: (message): string[] => [deps.fg("dim", message)],
    theme: {
      muted: (message) => deps.fg("dim", message),
      loading: (message) => deps.fg("dim", message),
      error: (message) => deps.fg("error", message),
    },
  });
  const showAction = (state: AsyncState<string>): void => {
    actionVisible = true;
    actionState.setState(state);
  };
  const clearAction = (): void => {
    actionVisible = false;
  };
  const selectedRecord = (): SubagentMonitorRecord | undefined => {
    const record = table.getSelection()?.row;
    return record === undefined ? undefined : (deps.status(record.id) ?? record);
  };
  function openSelected(): void {
    if (selectedRecord() === undefined) return;
    readMode = true;
    scroll = 0;
    deps.requestRender();
  }
  const syncTable = (focusedId?: string): readonly SubagentMonitorRecord[] => {
    const nextRows = rows();
    table.setRows(nextRows);
    const target =
      focusedId === undefined ? selected : nextRows.findIndex((record) => record.id === focusedId);
    selected = Math.max(0, Math.min(target, Math.max(0, nextRows.length - 1)));
    table.setSelectedIndex(selected);
    return nextRows;
  };
  const refreshMs =
    deps.refreshMs === undefined || !Number.isFinite(deps.refreshMs)
      ? TICK_MS
      : Math.max(100, Math.floor(deps.refreshMs));
  const timer = deps.records.length === 0 ? undefined : setInterval(deps.requestRender, refreshMs);
  timer?.unref?.();
  const select = (index: number): void => {
    const count = rows().length;
    selected = Math.max(0, Math.min(index, Math.max(0, count - 1)));
    table.setSelectedIndex(selected);
  };
  const runAction = (kind: "merge" | "prune"): void => {
    const record = selectedRecord();
    if (record === undefined) return;
    if (record.status === "running" || record.status === "needs-approval") {
      showAction({ status: "error", message: `agent still running — ${kind} after it settles` });
      deps.requestRender();
      return;
    }
    const action = kind === "merge" ? deps.merge : deps.prune;
    if (action === undefined) return;
    showAction({ status: "loading", message: `${kind}…` });
    void action(record.id)
      .then((result) => {
        if (result.ok) {
          showAction({
            status: "success",
            value: result.noop === true ? `${kind}d — no changes` : `${kind}d`,
          });
        } else {
          showAction({ status: "error", message: `${kind} failed: ${result.reason ?? "unknown"}` });
        }
        deps.requestRender();
        return undefined;
      })
      .catch((error: unknown) => {
        showAction({
          status: "error",
          message: `${kind} failed: ${error instanceof Error ? error.message : "unknown"}`,
        });
        deps.requestRender();
      });
    deps.requestRender();
  };
  const reorderSelected = (direction: -1 | 1): void => {
    const record = selectedRecord();
    if (record === undefined || deps.reorder === undefined) return;
    const from = orderedIds.indexOf(record.id);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= orderedIds.length) {
      showAction({ status: "error", message: "agent already at edge" });
      deps.requestRender();
      return;
    }
    const result = deps.reorder(record.id, direction);
    if (!result.ok) {
      showAction({ status: "error", message: `move failed: ${result.reason ?? "unknown"}` });
      deps.requestRender();
      return;
    }
    const moved = orderedIds.splice(from, 1)[0];
    if (moved !== undefined) orderedIds.splice(to, 0, moved);
    syncTable(record.id);
    showAction({ status: "success", value: direction < 0 ? "moved up" : "moved down" });
    deps.requestRender();
  };
  const renameSelected = (): void => {
    const record = selectedRecord();
    if (record === undefined || deps.rename === undefined) return;
    showAction({ status: "loading", message: "rename…" });
    void deps
      .rename(record.id)
      .then((result) => {
        if (result.ok) showAction({ status: "success", value: "renamed" });
        else
          showAction({ status: "error", message: `rename failed: ${result.reason ?? "unknown"}` });
        syncTable(record.id);
        deps.requestRender();
        return undefined;
      })
      .catch((error: unknown) => {
        showAction({
          status: "error",
          message: `rename failed: ${error instanceof Error ? error.message : "unknown"}`,
        });
        deps.requestRender();
      });
    deps.requestRender();
  };
  const stopSelected = (): void => {
    const record = selectedRecord();
    if (record?.status === "running" || record?.status === "needs-approval") deps.cancel(record.id);
    deps.requestRender();
  };
  const leaveOutput = (): void => {
    readMode = false;
    deps.requestRender();
  };
  const responsiveHint = (bindings: readonly Binding[], width: number): string =>
    deps.fg("dim", legendLine(bindings, width));
  const pointerAction = (index: number): void => {
    switch (index) {
      case POINTER_STOP:
        return stopSelected();
      case POINTER_MERGE:
        return runAction("merge");
      case POINTER_PRUNE:
        return runAction("prune");
      case POINTER_BACK:
        return leaveOutput();
      case POINTER_REORDER_UP:
        return reorderSelected(-1);
      case POINTER_REORDER_DOWN:
        return reorderSelected(1);
      case POINTER_RENAME:
        return renameSelected();
    }
  };
  const renderSurface = (
    width: number,
    maxRows: number | undefined,
    context?: RenderContext,
  ): string[] => {
    pointerActions = new Map<number, number>();
    const height =
      maxRows === undefined || !Number.isFinite(maxRows)
        ? undefined
        : Math.max(0, Math.floor(maxRows));
    const tableRows = syncTable(selectedRecord()?.id);
    const record = selectedRecord();
    if (readMode && record !== undefined) {
      const body = wrap(subagentMonitorOutput(record), width);
      const footer = [
        deps.fg("dim", clampLines(["actions · esc back"], width)[0] ?? ""),
        responsiveHint(MONITOR_READ_BINDINGS, width),
      ];
      const footerRows = height === undefined ? footer.length : Math.min(footer.length, height);
      const contentBudget = height === undefined ? Number.POSITIVE_INFINITY : height - footerRows;
      scroll = clampOffset(scroll, body.length);
      const header = [
        `${deps.fg(color(record.status), glyph(record.status))} ${deps.fg(color(record.status), record.name)}  ${deps.fg("dim", "output")}`,
        deps.fg(
          "dim",
          `lines ${body.length === 0 ? 0 : scroll + 1}-${Math.min(scroll + READ_WINDOW, body.length)} / ${body.length}`,
        ),
      ];
      const bodyBudget = Math.max(0, contentBudget - header.length);
      const visible = body.slice(scroll, scroll + Math.min(READ_WINDOW, bodyBudget));
      const content = clampLines([...header, ...visible], width).slice(0, contentBudget);
      const lines = [...content, ...footer.slice(0, footerRows)];
      const backRow = content.length;
      if (footerRows > 0) pointerActions.set(backRow, POINTER_BACK);
      context?.publish({
        id: "subagent-monitor-output",
        column: 0,
        row: 0,
        width: Math.max(1, width),
        height: Math.max(1, content.length),
        activateOnRelease: true,
        handlePointer: (intent) => {
          if (intent.kind === "scroll") {
            scroll += intent.delta;
            deps.requestRender();
          } else if (intent.kind === "activate" || intent.kind === "dismiss") {
            leaveOutput();
          }
        },
      });
      if (footerRows > 0)
        context?.publish({
          id: "subagent-monitor-back",
          column: 0,
          row: backRow,
          width: Math.max(1, width),
          height: 1,
          clickOnly: true,
          handlePointer: (intent) => {
            if (intent.kind === "activate" || intent.kind === "dismiss") leaveOutput();
          },
        });
      return lines;
    }
    const legend = responsiveHint(MONITOR_BINDINGS, width);
    const reserveLegend = height === undefined ? 1 : height > 0 ? 1 : 0;
    const bodyBudget = height === undefined ? undefined : Math.max(0, height - reserveLegend);
    if (tableRows.length === 0) {
      const empty = clampLines(
        [
          deps.fg("dim", "no subagents this session"),
          deps.fg("dim", "start background work from /agents"),
        ],
        width,
      );
      return [
        ...empty.slice(0, bodyBudget),
        ...(height === undefined || reserveLegend > 0 ? [legend] : []),
      ];
    }
    const currentPersona = personaLine(deps);
    const showPersona =
      currentPersona !== undefined && (bodyBudget === undefined || bodyBudget > 1);
    const listBudget =
      bodyBudget === undefined
        ? MAX_VISIBLE
        : Math.max(1, Math.min(MAX_VISIBLE, bodyBudget - (showPersona ? 1 : 0)));
    const listContext = showPersona ? context?.offset(1) : context;
    const listLines = table.renderViewport(width, listBudget, listContext);
    const detail =
      record === undefined
        ? [deps.fg("dim", "no agent selected")]
        : renderSubagentMonitorDetail(record, deps.now(), deps.fg, deps.settings?.(record.name));
    const actions = actionLines(record, deps);
    const actionStatus = actionVisible ? actionState.render(width) : [];
    const body = clampLines(
      [
        ...(showPersona && currentPersona !== undefined ? [deps.fg("accent", currentPersona)] : []),
        ...listLines,
        deps.fg("dim", rule()(Math.min(Math.max(1, width), SEPARATOR_WIDTH))[0] ?? ""),
        ...detail,
        ...actions.map((action) => deps.fg("dim", action.text)),
        ...actionStatus,
      ],
      width,
    );
    const visibleBody = body.slice(0, bodyBudget);
    visibleListRows = Math.max(
      0,
      Math.min(listLines.length, visibleBody.length - (showPersona ? 1 : 0)),
    );
    const actionRow = (showPersona ? 1 : 0) + listLines.length + 1 + detail.length;
    for (const [offset, action] of actions.entries()) {
      const row = actionRow + offset;
      if (row >= visibleBody.length) continue;
      pointerActions.set(row, action.pointer);
      context?.publish({
        id: `subagent-monitor-${action.pointer}`,
        column: 0,
        row: actionRow + offset,
        width: Math.max(1, width),
        height: 1,
        clickOnly: true,
        handlePointer: (intent) => {
          if (intent.kind === "activate") pointerAction(action.pointer);
        },
      });
    }
    return [...visibleBody, ...(reserveLegend > 0 ? [legend] : [])];
  };
  return {
    render(width: number, context?: RenderContext): string[] {
      return renderSurface(width, undefined, context);
    },
    renderViewport(width: number, height: number, context?: RenderContext): string[] {
      return renderSurface(width, height, context);
    },
    handleInput(data: string): void {
      syncTable(selectedRecord()?.id);
      if (readMode) {
        if (data === KEY_ESC) readMode = false;
        else if (data === KEY_UP || data === "k") scroll -= 1;
        else if (data === KEY_DOWN || data === "j") scroll += 1;
        else if (data === KEY_PAGE_UP) scroll -= READ_WINDOW;
        else if (data === KEY_PAGE_DOWN) scroll += READ_WINDOW;
        else return;
        deps.requestRender();
        return;
      }
      if (data === "x") return stopSelected();
      if (data === "m") return runAction("merge");
      if (data === "p") return runAction("prune");
      if (data === "r") return renameSelected();
      const keybindings = getKeybindings();
      if (data === "q" || keybindings.matches(data, "tui.select.cancel"))
        return deps.done(undefined);
      if (data === KEY_SHIFT_UP) return reorderSelected(-1);
      if (data === KEY_SHIFT_DOWN) return reorderSelected(1);
      if (data === "\n" || keybindings.matches(data, "tui.select.confirm")) return openSelected();
      const count = rows().length;
      if (count === 0) return;
      clearAction();
      if (keybindings.matches(data, "tui.select.up")) select((selected + count - 1) % count);
      else if (keybindings.matches(data, "tui.select.down")) select((selected + 1) % count);
      else if (keybindings.matches(data, "tui.select.pageUp")) select(selected - MAX_VISIBLE + 1);
      else if (keybindings.matches(data, "tui.select.pageDown")) select(selected + MAX_VISIBLE - 1);
    },
    invalidate(): void {
      table.invalidate();
      actionState.invalidate();
    },
    mouseTarget: {
      hitTest: (row) =>
        pointerActions.get(row) ??
        (readMode
          ? undefined
          : tableItemIndex(
              row - (personaLine(deps) === undefined ? 0 : 1),
              selected,
              rows().length,
              visibleListRows,
            )),
      scrollBy: (delta) => {
        if (readMode) scroll += delta;
        else if (rows().length > 0) select(selected + delta);
        deps.requestRender();
      },
      hover: (index) => {
        if (index >= 0 && !readMode) {
          select(index);
          deps.requestRender();
        }
      },
      activate: (index) => {
        if (index < 0) pointerAction(index);
        else if (!readMode) {
          select(index);
          openSelected();
        }
      },
    },
    dispose(): void {
      if (timer !== undefined) clearInterval(timer);
      table.dispose();
      actionState.dispose();
    },
  };
}
