import type { Configuration } from "./config.ts";
import { KINDS, type FileReport, type Issue, type Kind } from "./scanner.ts";

export const clip = (value: string, limit: number) => {
  const flat = value.replace(/\s+/gu, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

/** What an issue says in a table: the kind, with the reason where the kind alone is not enough. */
export const describe = (issue: Issue) =>
  issue.kind === "malformed" || issue.kind === "secret"
    ? `${issue.kind}: ${issue.note}`
    : issue.kind === "tracked"
      ? issue.note
      : issue.kind;

/** Whether the issue's kind is worth a warning rather than just a note, for the summary badges. */
export const TONES: Readonly<Record<Kind, "danger" | "warning" | "info">> = {
  secret: "danger",
  tracked: "danger",
  malformed: "danger",
  missing: "warning",
  duplicate: "warning",
  empty: "info",
  extra: "info",
};

export const count = (files: readonly FileReport[], kind: Kind) =>
  files.reduce((sum, file) => sum + file.issues.filter((issue) => issue.kind === kind).length, 0);

export const kindCounts = (files: readonly FileReport[]) =>
  KINDS.map((kind) => [kind, count(files, kind)] as const).filter(([, n]) => n > 0);

/** The rows of one file's table; `all` adds the keys without a finding. */
export function rowsOf(
  file: FileReport,
  view: "issues" | "all",
  filter: string,
  config: Configuration,
) {
  const needle = filter.toLowerCase();
  const rows: string[][] = [];
  const flagged = new Set<string>();
  for (const issue of file.issues) {
    if (issue.key !== "") flagged.add(issue.key);
    rows.push([
      issue.key === "" ? "-" : clip(issue.key, config.keyWidth),
      describe(issue),
      issue.line === 0 ? "-" : String(issue.line),
      issue.masked === "" ? "-" : issue.masked,
    ]);
  }
  if (view === "all")
    for (const info of file.keys)
      if (!flagged.has(info.key))
        rows.push([clip(info.key, config.keyWidth), "ok", String(info.line), info.masked]);
  return rows.filter(
    (row) => needle === "" || `${file.path} ${row[0]} ${row[1]}`.toLowerCase().includes(needle),
  );
}
