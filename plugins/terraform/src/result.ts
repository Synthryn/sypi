import type { Outcome } from "./cli.ts";

/** What every tool returns: a table of what was found, and text for what the program printed. */
export interface Result {
  readonly type: string;
  readonly summary: string;
  readonly command: string;
  readonly status: "ok" | "failed" | "timed_out" | "refused" | "running";
  readonly exitCode: number | null;
  /** `terraform` or `tofu`. */
  readonly tool: string;
  /** The directory the call ran in, relative to the workspace. */
  readonly dir: string;
  readonly workspace: string;
  /** Whether the directory or workspace matches the protection patterns. */
  readonly protected: boolean;
  /** Names a saved plan: what `tf.apply` takes. Empty when nothing was saved. */
  readonly digest: string;
  readonly create: number;
  readonly update: number;
  readonly delete: number;
  readonly replace: number;
  readonly columns: string[];
  readonly rows: string[][];
  readonly text: string;
  readonly truncated: boolean;
  /** The host's job id of an apply. */
  readonly job: string;
  readonly refused: boolean;
}

export const clip = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;
export const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

/** A result with every field set; text, summary and command stay inside the output schema's limits. */
export const blank = (over: Partial<Result>): Result => ({
  type: "",
  status: "ok",
  exitCode: 0,
  tool: "",
  dir: ".",
  workspace: "",
  protected: false,
  digest: "",
  create: 0,
  update: 0,
  delete: 0,
  replace: 0,
  columns: [],
  rows: [],
  truncated: false,
  job: "",
  refused: false,
  ...over,
  command: clip(over.command ?? "", 4096),
  text: clip(over.text ?? "", 65000),
  summary: clip(over.summary ?? "", 512),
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
    summary: reason,
    text: reason,
    refused: true,
  });

/** A command that did not succeed: its exit code and what it said. */
export function failure(command: string, outcome: Outcome, over: Partial<Result> = {}): Result {
  const said = (outcome.stderr || outcome.stdout).trim();
  const how = outcome.timedOut
    ? "timed out"
    : outcome.aborted
      ? "was cancelled"
      : `exited ${outcome.code ?? "without a code"}`;
  return blank({
    ...over,
    type: "error",
    status: outcome.timedOut ? "timed_out" : "failed",
    exitCode: outcome.code,
    command,
    summary: `${command} ${how}${said === "" ? "" : `: ${said.split("\n")[0]}`}`,
    text: said,
    truncated: outcome.truncated,
  });
}

/** Rows as a result table, cut to `limit`, every cell one clipped line. */
export function table(
  columns: string[],
  all: readonly string[][],
  limit: number,
): { columns: string[]; rows: string[][]; cut: boolean } {
  const rows = all
    .slice(0, limit)
    .map((row) => row.map((cell) => clip(cell.replaceAll(/\s+/gu, " "), 200)));
  return { columns, rows, cut: all.length > rows.length };
}
