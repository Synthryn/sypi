import type { PluginHostJson } from "sypi/sdk/host";
import { SEVERITIES, SOURCES, type Configuration, type Severity, type Source } from "./config.ts";
import { rank, type Finding } from "./detect.ts";
import type { Scan } from "./scanner.ts";

/** What `secrets.scan` answers. Masks, places and counts only: never a character of a secret. */
export interface Table {
  readonly type: string;
  readonly summary: string;
  readonly count: number;
  readonly columns: string[];
  readonly rows: string[][];
  readonly truncated: boolean;
}

export interface ScanInput {
  readonly source: Source;
  readonly file: string;
  readonly severity: Severity;
  readonly limit: number;
}

export function scanInput(input: PluginHostJson, config: Configuration): ScanInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid input");
  for (const key of Object.keys(input))
    if (!["source", "file", "severity", "limit"].includes(key)) throw new Error("Invalid input");
  const {
    source = config.source,
    file = "",
    severity = config.minSeverity,
    limit,
  } = input as Record<string, PluginHostJson>;
  if (typeof source !== "string" || !SOURCES.includes(source as Source))
    throw new Error(`source must be one of ${SOURCES.join(", ")}`);
  if (typeof file !== "string" || file.length > 300) throw new Error("file must be text");
  if (typeof severity !== "string" || !SEVERITIES.includes(severity as Severity))
    throw new Error(`severity must be one of ${SEVERITIES.join(", ")}`);
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1))
    throw new Error("limit must be a whole number from 1 to 100");
  return {
    source: source as Source,
    file,
    severity: severity as Severity,
    limit: Math.min(limit ?? config.toolRows, config.toolRows),
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const placeOf = (finding: Finding) => `${finding.path}:${finding.line}`;

export const selected = (scan: Scan, file: string, severity: Severity): Finding[] =>
  scan.findings.filter(
    (finding) => finding.path.includes(file) && rank(finding.severity) >= rank(severity),
  );

/** `secrets.scan`: where the credentials are and what kind, never what they are. */
export function table(scan: Scan, input: ScanInput): Table {
  const all = selected(scan, input.file, input.severity);
  const rows = all
    .slice(0, input.limit)
    .map((finding) => [
      finding.severity,
      finding.rule,
      finding.path,
      String(finding.line),
      finding.commit ?? "-",
      finding.masked,
    ]);
  const where =
    scan.source === "history"
      ? `${plural(scan.files, "file")} and ${plural(scan.commits, "commit")}`
      : plural(scan.files, "file");
  const notes = scan.notes.length === 0 ? "" : ` Not covered: ${scan.notes.join("; ")}.`;
  return {
    type: "secrets-scan",
    summary:
      `${plural(all.length, "possible secret")} in ${where}${scan.allowed > 0 ? `, ${scan.allowed} allowlisted` : ""}${all.length > rows.length ? `; first ${rows.length} shown` : ""}. Values are masked.${notes}`.slice(
        0,
        600,
      ),
    count: all.length,
    columns: ["severity", "rule", "file", "line", "commit", "value"],
    rows,
    truncated: all.length > rows.length,
  };
}
