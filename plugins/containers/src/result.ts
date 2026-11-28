import type { Outcome } from "./cli.ts";

/** What every tool returns: a table when the call listed something, text when it read or ran something. */
export interface Result {
  readonly type: string;
  readonly summary: string;
  readonly command: string;
  readonly status: "ok" | "failed" | "timed_out" | "refused" | "following";
  readonly exitCode: number | null;
  readonly columns: string[];
  readonly rows: string[][];
  readonly text: string;
  readonly truncated: boolean;
  /** The host's job id of a followed log. */
  readonly job: string;
  readonly refused: boolean;
}

export const clip = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;
export const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The output schema's limits: a result past them would be refused as a whole. */
const blank = (over: Partial<Result>): Result => ({
  type: "",
  summary: "",
  command: "",
  status: "ok",
  exitCode: 0,
  columns: [],
  rows: [],
  text: "",
  truncated: false,
  job: "",
  refused: false,
  ...over,
  ...(over.command === undefined ? {} : { command: clip(over.command, 4096) }),
  ...(over.text === undefined ? {} : { text: clip(over.text, 65000) }),
  ...(over.summary === undefined ? {} : { summary: clip(over.summary, 512) }),
});

/**
 * What the model sees when a call is refused before anything ran. A failed invocation is shown to it
 * only as "denied by policy", so the reason travels in an ordinary result instead.
 */
export const refusal = (reason: string): Result =>
  blank({
    type: "refused",
    status: "refused",
    exitCode: null,
    summary: reason.slice(0, 512),
    text: reason,
    refused: true,
  });

/** A command that did not succeed: its exit code and what it said. */
export function failure(command: string, outcome: Outcome): Result {
  const said = (outcome.stderr || outcome.stdout).trim();
  const how = outcome.timedOut
    ? "timed out"
    : outcome.aborted
      ? "was cancelled"
      : `exited ${outcome.code ?? "without a code"}`;
  return blank({
    type: "error",
    status: outcome.timedOut ? "timed_out" : "failed",
    exitCode: outcome.code,
    command,
    summary: clip(`${command} ${how}${said === "" ? "" : `: ${said.split("\n")[0]}`}`, 512),
    text: said,
    truncated: outcome.truncated,
  });
}

/** Rows as a table card, cut to `limit`. */
export function table(
  type: string,
  noun: string,
  command: string,
  columns: string[],
  all: string[][],
  limit: number,
  outcome: Outcome,
  hint = "",
): Result {
  const rows = all
    .slice(0, limit)
    .map((row) => row.map((cell) => clip(cell.replaceAll(/\s+/gu, " "), 200)));
  const cut = all.length > rows.length;
  return blank({
    type,
    command,
    columns,
    rows,
    truncated: cut || outcome.truncated,
    summary:
      all.length === 0
        ? `No ${noun}s.`
        : `${plural(all.length, noun)}${cut ? `, ${rows.length} shown` : ""}.${hint}`,
  });
}

/** Text the command printed (logs, exec output, build output). */
export function printed(
  type: string,
  summary: string,
  command: string,
  text: string,
  outcome: Outcome,
  extra: Partial<Result> = {},
): Result {
  return blank({ type, summary, command, text, truncated: outcome.truncated, ...extra });
}
