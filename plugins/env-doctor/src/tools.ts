import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import type { Report } from "./doctor.ts";

/** What `doctor.check` answers: program names, versions and install commands; nothing from the project's files. */
export interface Table {
  readonly type: string;
  readonly summary: string;
  readonly count: number;
  readonly columns: string[];
  readonly rows: string[][];
  readonly truncated: boolean;
}

export const KINDS = ["summary", "issues", "hints"] as const;
export interface CheckInput {
  readonly kind: (typeof KINDS)[number];
  readonly tool: string;
  readonly limit: number;
}

export function checkInput(input: PluginHostJson, config: Configuration): CheckInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid input");
  for (const key of Object.keys(input))
    if (!["kind", "tool", "limit"].includes(key)) throw new Error("Invalid input");
  const { kind = "summary", tool = "", limit } = input as Record<string, PluginHostJson>;
  if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind))
    throw new Error(`kind must be one of ${KINDS.join(", ")}`);
  if (typeof tool !== "string" || tool.length > 100) throw new Error("tool must be text");
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1))
    throw new Error("limit must be a whole number from 1 to 100");
  return {
    kind: kind as CheckInput["kind"],
    tool,
    limit: Math.min(limit ?? config.toolRows, config.toolRows),
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** `doctor.check`: every check with wanted and installed versions, only the problems, or the commands that fix them. */
export function check(report: Report, input: CheckInput): Table {
  const rows = report.rows.filter((row) => row.tool.includes(input.tool));
  const bad = rows.filter((row) => row.status !== "ok");
  const summary = `${plural(rows.length, "check")}, ${plural(bad.length, "problem")}.`;
  if (input.kind === "hints") {
    const all = bad.flatMap((row) =>
      row.hints.map((hint) => [row.tool, row.status, hint.manager, hint.command]),
    );
    const out = all.slice(0, input.limit);
    return {
      type: "env-doctor",
      summary: `${summary} ${plural(all.length, "install command")}; none was run.`,
      count: all.length,
      columns: ["tool", "status", "manager", "command"],
      rows: out,
      truncated: all.length > out.length,
    };
  }
  const listed = input.kind === "issues" ? bad : rows;
  const out = listed.slice(0, input.limit);
  return {
    type: "env-doctor",
    summary,
    count: listed.length,
    columns: ["tool", "wanted", "installed", "status", "from", "note"],
    rows: out.map((row) =>
      [row.tool, row.wanted, row.installed, row.status, row.source, row.note].map((cell) =>
        cell.slice(0, 300),
      ),
    ),
    truncated: listed.length > out.length,
  };
}
