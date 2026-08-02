/**
 * sypi-report/store — JSONL persistence for on-the-fly bug reports.
 *
 * One line per report at `sypi/reports/reports.jsonl`, a growing
 * per-domain log. Reads skip malformed lines instead of failing;
 * rewrites (archive / delete) go write-then-rename so a crash never
 * truncates the log.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  isStructuredReportRecord,
  screenDraftSecrets,
  type StructuredReportRecord,
} from "@synthryn/sypi-coding-agent/extension-api";
import { stateDir } from "../../core/paths.ts";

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

/** Legacy quick notes and v2 issue drafts can coexist in one append-only log. */
export type StoredReportRecord = ReportRecord | StructuredReportRecord;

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

export function readReports(): ReportRecord[] {
  return readStoredReports().filter(isLegacyReportRecord);
}

/**
 * Read every recognized entry. Legacy quick notes remain intact; callers never
 * synthesize structured values from their free text.
 */
export function readStoredReports(): StoredReportRecord[] {
  const path = reportsPath();
  if (!existsSync(path)) return [];
  const records: StoredReportRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isLegacyReportRecord(parsed) || isStructuredReportRecord(parsed)) records.push(parsed);
    } catch {
      // A corrupt line loses one report, never the board.
    }
  }
  return records;
}

function isLegacyReportRecord(value: unknown): value is ReportRecord {
  return isReportRecord(value);
}

export function appendReport(record: ReportRecord): void {
  appendFileSync(reportsPath(), `${JSON.stringify(record)}\n`, "utf8");
}

export function appendStructuredReport(record: StructuredReportRecord): void {
  if (screenDraftSecrets(record).length > 0) {
    throw new Error("report draft contains likely credential");
  }
  appendFileSync(reportsPath(), `${JSON.stringify(record)}\n`, "utf8");
}

/** Rewrite the whole log (archive / delete), write-then-rename atomic. */
export function writeReports(records: readonly StoredReportRecord[]): void {
  const path = reportsPath();
  const tmp = `${path}.tmp`;
  const body = records.map((record) => JSON.stringify(record)).join("\n");
  writeFileSync(tmp, body === "" ? "" : `${body}\n`, "utf8");
  renameSync(tmp, path);
}

export function openReports<T extends StoredReportRecord>(records: readonly T[]): T[] {
  return records.filter((record) => record.archivedAt === undefined);
}

export function archivedReports<T extends StoredReportRecord>(records: readonly T[]): T[] {
  return records.filter((record) => record.archivedAt !== undefined);
}
