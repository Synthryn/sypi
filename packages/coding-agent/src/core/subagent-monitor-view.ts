import {
  collapse,
  formatElapsed as elapsed,
  statusColor as color,
  statusGlyph as glyph,
  statusLabel as label,
} from "./subagent-activity-strip.ts";
import type {
  SubagentMonitorDeps,
  SubagentMonitorForeground,
  SubagentMonitorRecord,
} from "./subagent-monitor.ts";

const DETAIL_TAIL_ROWS = 8;
export const READ_WINDOW = 16;
export const POINTER_STOP = -1;
export const POINTER_MERGE = -2;
export const POINTER_PRUNE = -3;
export const POINTER_BACK = -4;
export const POINTER_REORDER_UP = -5;
export const POINTER_REORDER_DOWN = -6;
export const POINTER_RENAME = -7;

export function clampOffset(offset: number, total: number): number {
  return Math.max(0, Math.min(Math.floor(offset), Math.max(0, total - READ_WINDOW)));
}

export function wrap(text: string, width: number): string[] {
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

export function tableItemIndex(
  row: number,
  selected: number,
  count: number,
  visibleRows: number,
): number | undefined {
  if (row < 0 || row >= Math.min(visibleRows, count)) return undefined;
  const start = Math.max(0, Math.min(selected - visibleRows + 1, count - visibleRows));
  const index = start + row;
  return index < count ? index : undefined;
}

interface MonitorActionLine {
  readonly text: string;
  readonly pointer: number;
}

export function actionLines(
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

export function personaLine(deps: Pick<SubagentMonitorDeps, "currentPersona">): string | undefined {
  const persona = deps.currentPersona?.();
  return persona === undefined || persona === "" ? undefined : `you · ${persona}`;
}

export function subagentMonitorOutput(record: SubagentMonitorRecord): string {
  if (record.result !== undefined && record.result.trim() !== "") return record.result;
  return record.tail !== undefined && record.tail.length > 0
    ? record.tail.join("\n")
    : "(no output yet)";
}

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
