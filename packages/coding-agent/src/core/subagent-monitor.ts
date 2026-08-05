import {
  SelectList,
  type Component,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
} from "@synthryn/sypi-tui";
import type { ThemeColor } from "../modes/interactive/theme/theme.ts";
import { rule } from "./tui/frame.ts";
import { clampLines } from "./tui/width.ts";

const DETAIL_TAIL_ROWS = 8;
const MAX_VISIBLE = 8;
const READ_WINDOW = 16;
const TICK_MS = 500;
const SEPARATOR_WIDTH = 48;
const LAYOUT: SelectListLayoutOptions = { minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: 24 };
const KEY_ESC = "\u001b";
const KEY_UP = "\u001b[A";
const KEY_DOWN = "\u001b[B";
const KEY_PAGE_UP = "\u001b[5~";
const KEY_PAGE_DOWN = "\u001b[6~";
const POINTER_STOP = -1;
const POINTER_MERGE = -2;
const POINTER_PRUNE = -3;
const POINTER_BACK = -4;
const POINTER_REORDER_UP = -5;
const POINTER_REORDER_DOWN = -6;
const POINTER_RENAME = -7;
const KEY_SHIFT_UP = "\u001b[1;2A";
const KEY_SHIFT_DOWN = "\u001b[1;2B";

export type SubagentMonitorStatus = "running" | "needs-approval" | "done" | "failed";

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

export interface SubagentMonitorActionResult {
  readonly ok: boolean;
  readonly noop?: boolean;
  readonly reason?: string;
}

export type SubagentMonitorForeground = (color: ThemeColor, text: string) => string;

export interface SubagentMonitorDeps {
  readonly records: readonly SubagentMonitorRecord[];
  /** Persona for the foreground turn; it always leads the monitor. */
  readonly currentPersona?: () => string | undefined;
  readonly status: (id: string) => SubagentMonitorRecord | undefined;
  readonly now: () => number;
  readonly cancel: (id: string) => void;
  readonly merge?: (id: string) => Promise<SubagentMonitorActionResult>;
  readonly prune?: (id: string) => Promise<SubagentMonitorActionResult>;
  /** Move a live run by one row in the shared workspace. */
  readonly reorder?: (id: string, direction: -1 | 1) => SubagentMonitorActionResult;
  /** Prompt for then apply a live-run label. */
  readonly rename?: (id: string) => Promise<SubagentMonitorActionResult>;
  readonly settings?: (name: string) => string | undefined;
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

export const SUBAGENT_MONITOR_HINT =
  "↑↓/hover focus · enter/click expand · r rename · shift+↑↓ reorder · q/esc close";
export const SUBAGENT_MONITOR_READ_HINT = "↑↓/wheel scroll · esc/click collapse";

function collapse(text: string): string {
  return text.replaceAll(/\s+/gu, " ").trim();
}

function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function color(status: SubagentMonitorStatus): ThemeColor {
  switch (status) {
    case "needs-approval":
      return "syntaxType";
    case "done":
      return "success";
    case "failed":
      return "error";
    case "running":
      return "accent";
  }
}

function glyph(status: SubagentMonitorStatus): string {
  switch (status) {
    case "needs-approval":
      return "";
    case "done":
      return "";
    case "failed":
      return "";
    case "running":
      return "";
  }
}

function label(status: SubagentMonitorStatus): string {
  return status === "needs-approval" ? "needs you" : status;
}

function clampOffset(offset: number, total: number): number {
  return Math.max(0, Math.min(Math.floor(offset), Math.max(0, total - READ_WINDOW)));
}

function wrap(text: string, width: number): string[] {
  const columns = Math.max(1, Math.floor(width));
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replaceAll("\t", "  ");
    if (line.length === 0) lines.push("");
    else
      for (let start = 0; start < line.length; start += columns)
        lines.push(line.slice(start, start + columns));
  }
  return lines;
}

function itemIndex(row: number, selected: number, count: number): number | undefined {
  if (row < 0 || row >= Math.min(MAX_VISIBLE, count)) return undefined;
  const start = Math.max(
    0,
    Math.min(selected - Math.floor(MAX_VISIBLE / 2), Math.max(0, count - MAX_VISIBLE)),
  );
  const index = start + row;
  return index < count ? index : undefined;
}

interface MonitorActionLine {
  readonly text: string;
  readonly pointer: number;
}

function actionLines(
  record: SubagentMonitorRecord | undefined,
  deps: Pick<SubagentMonitorDeps, "merge" | "prune" | "reorder" | "rename">,
): readonly MonitorActionLine[] {
  if (record === undefined) return [];
  const actions: MonitorActionLine[] = [];
  if (record.status === "running" || record.status === "needs-approval") {
    actions.push({ text: "actions · x stop", pointer: POINTER_STOP });
  } else {
    if (deps.merge !== undefined)
      actions.push({ text: "actions · m merge", pointer: POINTER_MERGE });
    if (deps.prune !== undefined)
      actions.push({ text: "actions · p prune", pointer: POINTER_PRUNE });
  }
  if (deps.rename !== undefined)
    actions.push({ text: "actions · r rename", pointer: POINTER_RENAME });
  if (deps.reorder !== undefined) {
    actions.push({ text: "actions · shift+up move up", pointer: POINTER_REORDER_UP });
    actions.push({ text: "actions · shift+down move down", pointer: POINTER_REORDER_DOWN });
  }
  return actions;
}

function personaLine(deps: SubagentMonitorDeps): string | undefined {
  const persona = deps.currentPersona?.();
  return persona === undefined || persona === "" ? undefined : `you · ${persona}`;
}

/** Text shown by read mode: terminal result, live tail, or truthful empty state. */
export function subagentMonitorOutput(record: SubagentMonitorRecord): string {
  if (record.result !== undefined && record.result.trim() !== "") return record.result;
  return record.tail !== undefined && record.tail.length > 0
    ? record.tail.join("\n")
    : "(no output yet)";
}

/** Render selected subagent detail without runtime or extension dependencies. */
export function renderSubagentMonitorDetail(
  record: SubagentMonitorRecord,
  now: number,
  fg: SubagentMonitorForeground,
  settings?: string,
): string[] {
  const statusColor = color(record.status);
  const lines = [
    `${fg(statusColor, glyph(record.status))} ${fg(statusColor, record.name)}  ${fg("dim", `${label(record.status)} · ${elapsed(now - record.startedAt)}`)}`,
    fg("dim", `task  ${collapse(record.task)}`),
  ];
  if (settings !== undefined && settings !== "") lines.push(fg("dim", settings));
  const activity = record.latestActivity ?? record.tool;
  if (activity !== undefined && activity.trim() !== "") {
    const calls = record.toolCalls === undefined ? "" : ` · ${record.toolCalls} tool calls`;
    lines.push(fg("dim", `activity  ${collapse(activity)}${calls}`));
  }
  const tail = record.tail ?? [];
  if (tail.length === 0) lines.push(fg("dim", "(no activity yet)"));
  else for (const entry of tail.slice(-DETAIL_TAIL_ROWS)) lines.push(fg("dim", entry));
  return lines;
}

/**
 * Shared monitor interaction owner. Keyboard and pointer change same selection
 * then call same drill-in operation, so neither input path has hidden behavior.
 */
export function createSubagentMonitor(deps: SubagentMonitorDeps): SubagentMonitorComponent {
  let orderedIds = deps.records.map((record) => record.id);
  let items: SelectItem[] = [];
  let list: SelectList;
  let selected = 0;
  let readMode = false;
  let scroll = 0;
  let notice: string | undefined;
  let pointerActions = new Map<number, number>();
  const selectedRecord = (): SubagentMonitorRecord | undefined => {
    const id = list.getSelectedItem()?.value;
    return id === undefined ? undefined : deps.status(id);
  };
  const openSelected = (): void => {
    if (selectedRecord() === undefined) return;
    readMode = true;
    scroll = 0;
    deps.requestRender();
  };
  const rebuildList = (focusedId?: string): void => {
    const known = new Map(deps.records.map((record) => [record.id, record]));
    orderedIds = orderedIds.filter((id) => known.has(id));
    for (const record of deps.records)
      if (!orderedIds.includes(record.id)) orderedIds.push(record.id);
    items = orderedIds.flatMap((id) => {
      const record = deps.status(id) ?? known.get(id);
      return record === undefined
        ? []
        : [{ value: id, label: record.name, description: record.task }];
    });
    list = new SelectList(items, MAX_VISIBLE, deps.listTheme, LAYOUT);
    list.onSelectionChange = (item): void => {
      const index = items.findIndex((candidate) => candidate.value === item.value);
      if (index >= 0) selected = index;
    };
    list.onCancel = (): void => deps.done(undefined);
    list.onSelect = openSelected;
    const target =
      focusedId === undefined ? selected : items.findIndex((item) => item.value === focusedId);
    selected = Math.max(0, Math.min(target, Math.max(0, items.length - 1)));
    list.setSelectedIndex(selected);
  };
  rebuildList();
  const timer = items.length === 0 ? undefined : setInterval(deps.requestRender, TICK_MS);
  timer?.unref?.();
  const select = (index: number): void => {
    selected = Math.max(0, Math.min(index, Math.max(0, items.length - 1)));
    list.setSelectedIndex(selected);
  };
  const runAction = (kind: "merge" | "prune"): void => {
    const record = selectedRecord();
    if (record === undefined) return;
    if (record.status === "running" || record.status === "needs-approval") {
      notice = `agent still running — ${kind} after it settles`;
      deps.requestRender();
      return;
    }
    const action = kind === "merge" ? deps.merge : deps.prune;
    if (action === undefined) return;
    notice = `${kind}…`;
    void action(record.id)
      .then((result) => {
        notice = result.ok
          ? result.noop === true
            ? `${kind}d — no changes`
            : `${kind}d`
          : `${kind} failed: ${result.reason ?? "unknown"}`;
        deps.requestRender();
        return undefined;
      })
      .catch((error: unknown) => {
        notice = `${kind} failed: ${error instanceof Error ? error.message : "unknown"}`;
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
      notice = "agent already at edge";
      deps.requestRender();
      return;
    }
    const result = deps.reorder(record.id, direction);
    if (!result.ok) {
      notice = `move failed: ${result.reason ?? "unknown"}`;
      deps.requestRender();
      return;
    }
    const moved = orderedIds.splice(from, 1)[0];
    if (moved !== undefined) orderedIds.splice(to, 0, moved);
    rebuildList(record.id);
    notice = direction < 0 ? "moved up" : "moved down";
    deps.requestRender();
  };
  const renameSelected = (): void => {
    const record = selectedRecord();
    if (record === undefined || deps.rename === undefined) return;
    notice = "rename…";
    void deps
      .rename(record.id)
      .then((result) => {
        notice = result.ok ? "renamed" : `rename failed: ${result.reason ?? "unknown"}`;
        rebuildList(record.id);
        deps.requestRender();
        return undefined;
      })
      .catch((error: unknown) => {
        notice = `rename failed: ${error instanceof Error ? error.message : "unknown"}`;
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
  /** Footer chrome is clamped against its text width, never its paint markup,
   *  so a hint that fits the columns is not truncated by a color wrapper. */
  const clampHint = (hint: string, columns: number): string =>
    deps.fg("dim", clampLines([hint], columns)[0] ?? hint);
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
  return {
    render(width: number, context?: RenderContext): string[] {
      pointerActions = new Map<number, number>();
      const record = selectedRecord();
      if (readMode && record !== undefined) {
        const body = wrap(subagentMonitorOutput(record), width);
        scroll = clampOffset(scroll, body.length);
        const visible = body.slice(scroll, scroll + READ_WINDOW);
        const last = Math.min(scroll + READ_WINDOW, body.length);
        const lines = [
          ...clampLines(
            [
              `${deps.fg(color(record.status), glyph(record.status))} ${deps.fg(color(record.status), record.name)}  ${deps.fg("dim", "output")}`,
              deps.fg(
                "dim",
                `lines ${body.length === 0 ? 0 : scroll + 1}-${last} / ${body.length}`,
              ),
              ...visible,
            ],
            width,
          ),
          deps.fg("dim", "actions · esc back"),
          clampHint(SUBAGENT_MONITOR_READ_HINT, width),
        ];
        pointerActions.set(lines.length - 2, POINTER_BACK);
        context?.publish({
          id: "subagent-monitor-output",
          column: 0,
          row: 0,
          width: Math.max(1, width),
          height: Math.max(1, lines.length - 2),
          handlePointer: (intent) => {
            if (intent.kind === "scroll") {
              scroll += intent.delta;
              deps.requestRender();
            }
          },
        });
        context?.publish({
          id: "subagent-monitor-back",
          column: 0,
          row: lines.length - 2,
          width: Math.max(1, width),
          height: 1,
          handlePointer: (intent) => {
            if (intent.kind === "activate" || intent.kind === "dismiss") leaveOutput();
          },
        });
        return lines;
      }
      if (items.length === 0)
        return clampLines(
          [
            deps.fg("dim", "no subagents this session"),
            deps.fg("dim", "start background work from /agents"),
            deps.fg("dim", SUBAGENT_MONITOR_HINT),
          ],
          width,
        );
      const listLines = list.render(width, context);
      const detail =
        record === undefined
          ? [deps.fg("dim", "no agent selected")]
          : renderSubagentMonitorDetail(record, deps.now(), deps.fg, deps.settings?.(record.name));
      const actions = actionLines(record, deps);
      const currentPersona = personaLine(deps);
      const lines = [
        ...clampLines(
          [
            ...(currentPersona === undefined ? [] : [deps.fg("accent", currentPersona)]),
            ...listLines,
            deps.fg("dim", rule()(Math.min(Math.max(1, width), SEPARATOR_WIDTH))[0] ?? ""),
            ...detail,
            ...actions.map((action) => deps.fg("dim", action.text)),
            ...(notice === undefined ? [] : [deps.fg("dim", notice)]),
          ],
          width,
        ),
        clampHint(SUBAGENT_MONITOR_HINT, width),
      ];
      const actionRow =
        (currentPersona === undefined ? 0 : 1) + listLines.length + 1 + detail.length;
      for (const [offset, action] of actions.entries()) {
        const row = actionRow + offset;
        pointerActions.set(row, action.pointer);
        context?.publish({
          id: `subagent-monitor-${action.pointer}`,
          column: 0,
          row,
          width: Math.max(1, width),
          height: 1,
          handlePointer: (intent) => {
            if (intent.kind === "activate") pointerAction(action.pointer);
          },
        });
      }
      return lines;
    },
    handleInput(data: string): void {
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
      if (data === KEY_SHIFT_UP) return reorderSelected(-1);
      if (data === KEY_SHIFT_DOWN) return reorderSelected(1);
      if (data === "\r" || data === "\n") return openSelected();
      notice = undefined;
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
    mouseTarget: {
      hitTest: (row) =>
        pointerActions.get(row) ??
        (readMode
          ? undefined
          : itemIndex(row - (personaLine(deps) === undefined ? 0 : 1), selected, items.length)),
      scrollBy: (delta) => {
        if (readMode) scroll += delta;
        else if (items.length > 0) select(selected + delta);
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
    },
  };
}
