import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { describe } from "./rows.ts";
import { KINDS, type Kind, type Scan } from "./scanner.ts";

/** What `env.check` answers. Names, line numbers and counts only: no value, masked or not. */
export interface Table {
  readonly type: string;
  readonly summary: string;
  readonly count: number;
  readonly columns: string[];
  readonly rows: string[][];
  readonly truncated: boolean;
}

export interface CheckInput {
  readonly kind: "summary" | "issues" | Kind;
  readonly file: string;
  readonly limit: number;
}

const COUNTED = KINDS.filter((kind) => kind !== "tracked");

export function checkInput(input: PluginHostJson, config: Configuration): CheckInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid input");
  for (const key of Object.keys(input))
    if (!["kind", "file", "limit"].includes(key)) throw new Error("Invalid input");
  const { kind = "summary", file = "", limit } = input as Record<string, PluginHostJson>;
  if (typeof kind !== "string" || !["summary", "issues", ...KINDS].includes(kind))
    throw new Error(`kind must be summary, issues or one of ${KINDS.join(", ")}`);
  if (typeof file !== "string" || file.length > 300) throw new Error("file must be text");
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1))
    throw new Error("limit must be a whole number from 1 to 100");
  return {
    kind: kind as CheckInput["kind"],
    file,
    limit: Math.min(limit ?? config.toolRows, config.toolRows),
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** `env.check`: the env files with a count per finding kind, or the findings of one kind. */
export function check(scan: Scan, input: CheckInput): Table {
  const files = scan.files.filter((file) => file.path.includes(input.file));
  const findings = files.reduce((sum, file) => sum + file.issues.length, 0);
  const note = scan.capped ? " (the scan hit its limits)" : "";
  if (input.kind === "summary") {
    const rows = files
      .slice(0, input.limit)
      .map((file) => [
        file.path,
        file.template ? "template" : file.exists ? (file.templatePath ?? "no template") : "absent",
        String(file.keys.length),
        ...COUNTED.map((kind) => String(file.issues.filter((item) => item.kind === kind).length)),
        file.tracked ? "yes" : "no",
      ]);
    return {
      type: "env-files",
      summary: `${plural(files.length, "env file")}, ${plural(findings, "finding")}${scan.git ? "" : "; not a git repository, so no secrets were looked for in tracked files"}.${note}`,
      count: files.length,
      columns: ["file", "compared with", "keys", ...COUNTED, "tracked"],
      rows,
      truncated: files.length > rows.length,
    };
  }
  const all = files.flatMap((file) =>
    file.issues
      .filter((issue) => input.kind === "issues" || issue.kind === input.kind)
      .map((issue) => [
        file.path,
        issue.kind,
        issue.key === "" ? "-" : issue.key,
        issue.line === 0 ? "-" : String(issue.line),
        describe(issue),
      ]),
  );
  const rows = all.slice(0, input.limit);
  return {
    type: "env-files",
    summary:
      all.length === 0
        ? `No ${input.kind === "issues" ? "finding" : input.kind} in ${plural(files.length, "env file")}.${note}`
        : `${plural(all.length, input.kind === "issues" ? "finding" : `${input.kind} finding`)}${all.length > rows.length ? `, first ${rows.length} shown` : ""}. Values are never shown.${note}`,
    count: all.length,
    columns: ["file", "kind", "key", "line", "detail"],
    rows,
    truncated: all.length > rows.length,
  };
}
