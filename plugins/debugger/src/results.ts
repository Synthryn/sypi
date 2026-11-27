import { readFileSync } from "node:fs";
import { relative } from "node:path";
import type { Configuration } from "./config.ts";
import type { DebugSession, Frame } from "./session.ts";

/** Shaped like a reader result, so the host draws `columns` and `rows` as a table. */
export interface Result {
  readonly type: "debug";
  readonly ok: boolean;
  readonly state: string;
  readonly summary: string;
  readonly text: string;
  readonly columns: string[];
  readonly rows: string[][];
  readonly truncated: boolean;
}

const CELL = 140;
const SUMMARY = 590;
const TEXT = 12000;
export const clip = (value: string, limit = CELL) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

export function result(
  session: DebugSession,
  ok: boolean,
  summary: string,
  extra: Partial<Pick<Result, "text" | "columns" | "rows" | "truncated">> = {},
): Result {
  return {
    type: "debug",
    ok,
    state: session.state,
    summary: clip(summary.replace(/\s+/gu, " "), SUMMARY),
    text: clip(extra.text ?? "", TEXT),
    columns: extra.columns ?? [],
    rows: (extra.rows ?? []).map((row) => row.map((cell) => clip(cell))),
    truncated: extra.truncated ?? false,
  };
}

/** The path as the workspace sees it, so a table is not full of home directories. */
export const shortPath = (workspace: string, file: string): string => {
  const inside = relative(workspace, file);
  return inside === "" || inside.startsWith("..") ? file : inside;
};

export const place = (workspace: string, frame: Frame) =>
  `${shortPath(workspace, frame.source)}:${frame.line}`;

/** A few numbered source lines around `line`, the stopped one marked. */
export function context(file: string | undefined, line: number, around: number): string {
  if (file === undefined || around < 0) return "";
  try {
    const lines = readFileSync(file, "utf8").split("\n");
    const from = Math.max(1, line - around);
    const to = Math.min(lines.length, line + around);
    const width = String(to).length;
    return Array.from({ length: to - from + 1 }, (_, offset) => {
      const number = from + offset;
      return `${number === line ? ">" : " "} ${String(number).padStart(width)} | ${lines[number - 1] ?? ""}`;
    }).join("\n");
  } catch {
    return "";
  }
}

/** Where the program is now, as one sentence. */
export function whereIs(session: DebugSession, top: Frame | undefined, workspace: string): string {
  if (session.state === "stopped") {
    const why = session.stop?.text
      ? `${session.stop.reason}: ${session.stop.text}`
      : (session.stop?.reason ?? "stopped");
    return top
      ? `Stopped (${why}) in ${top.name} at ${place(workspace, top)}.`
      : `Stopped (${why}).`;
  }
  if (session.state === "running") return "The program is running; no breakpoint was hit yet.";
  if (session.state === "terminated")
    return session.endNote !== ""
      ? session.endNote
      : `The program ended${session.exitCode === undefined ? "" : ` with exit code ${session.exitCode}`}.`;
  return "Nothing is being debugged.";
}

/** The program's output after what a call did, with a note when the start was cut. */
export function outputText(session: DebugSession, config: Configuration): string {
  const out = session.takeOutput(config.maxOutputBytes);
  if (out.text === "") return "";
  return `[output${out.cut > 0 ? `, ${out.cut} characters dropped before this` : ""}]\n${out.text.replace(/\n$/u, "")}`;
}

/** The frames a table shows: the program's own, with Node.js internals counted instead of listed. */
export function visibleFrames(
  frames: readonly Frame[],
  hide: boolean,
): { shown: readonly Frame[]; hidden: number } {
  const own = frames.filter((frame) => !frame.source.startsWith("node:"));
  return !hide || own.length === 0
    ? { shown: frames, hidden: 0 }
    : { shown: own, hidden: frames.length - own.length };
}
