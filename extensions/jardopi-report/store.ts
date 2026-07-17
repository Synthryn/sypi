/**
 * jardopi-report/store — JSONL persistence for on-the-fly bug reports.
 *
 * One line per report at `jardopi/reports/reports.jsonl` (L3 global state,
 * Part 1.5 clause 1 — a growing per-domain log, the `mysql/audit.jsonl`
 * precedent). Reads skip malformed lines instead of failing (clause 5);
 * rewrites (archive / delete) go write-then-rename so a crash never
 * truncates the log.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../../core/index.ts";

/** One filed report plus the session context captured with it. */
export interface ReportRecord {
  id: string;
  createdAt: number;
  text: string;
  cwd: string;
  repo?: string;
  branch?: string;
  model?: string;
  /** Set when the report was flushed by a copy-all; absent = still open. */
  archivedAt?: number;
}

/** The reports log path; its dir is created on demand. */
export function reportsPath(): string {
  return join(stateDir("reports"), "reports.jsonl");
}

function isReportRecord(value: unknown): value is ReportRecord {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row["id"] === "string" &&
    typeof row["createdAt"] === "number" &&
    typeof row["text"] === "string" &&
    typeof row["cwd"] === "string"
  );
}

/** Every stored report in file order. Malformed lines are skipped, never fatal. */
export function readReports(): ReportRecord[] {
  const path = reportsPath();
  if (!existsSync(path)) return [];
  const records: ReportRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isReportRecord(parsed)) records.push(parsed);
    } catch {
      // A corrupt line loses one report, never the board (Part 1.5 clause 5).
    }
  }
  return records;
}

/** Append one report to the log. */
export function appendReport(record: ReportRecord): void {
  appendFileSync(reportsPath(), `${JSON.stringify(record)}\n`, "utf8");
}

/** Rewrite the whole log (archive / delete), write-then-rename atomic. */
export function writeReports(records: readonly ReportRecord[]): void {
  const path = reportsPath();
  const tmp = `${path}.tmp`;
  const body = records.map((record) => JSON.stringify(record)).join("\n");
  writeFileSync(tmp, body === "" ? "" : `${body}\n`, "utf8");
  renameSync(tmp, path);
}

/** Reports not yet flushed by a copy-all. */
export function openReports(records: readonly ReportRecord[]): ReportRecord[] {
  return records.filter((record) => record.archivedAt === undefined);
}

/** Reports already flushed by a copy-all. */
export function archivedReports(records: readonly ReportRecord[]): ReportRecord[] {
  return records.filter((record) => record.archivedAt !== undefined);
}
