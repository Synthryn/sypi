/** JSONL persistence for user-authored reports. */
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  isStructuredReportRecord,
  screenDraftSecrets,
  type StructuredReportRecord,
} from "./report-model.ts";
import { extensionStateDir } from "./state-paths.ts";

export interface ReportRecord {
  readonly id: string;
  readonly createdAt: number;
  readonly text: string;
  readonly cwd: string;
  readonly repo?: string;
  readonly branch?: string;
  readonly model?: string;
  readonly version?: string;
  readonly platform?: string;
  readonly archivedAt?: number;
}

/** Legacy notes and structured report drafts coexist in the append-only log. */
export type StoredReportRecord = ReportRecord | StructuredReportRecord;

export interface ReportStoreOptions {
  readonly directory?: () => string;
  readonly exists?: (path: string) => boolean;
  readonly readText?: (path: string) => string;
  readonly appendText?: (path: string, text: string) => void;
  readonly writeText?: (path: string, text: string) => void;
  readonly rename?: (source: string, destination: string) => void;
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

/** Owns the reports JSONL contract while allowing hermetic storage tests. */
export class ReportStore {
  readonly #directory: () => string;
  readonly #exists: (path: string) => boolean;
  readonly #readText: (path: string) => string;
  readonly #appendText: (path: string, text: string) => void;
  readonly #writeText: (path: string, text: string) => void;
  readonly #rename: (source: string, destination: string) => void;

  constructor(options: ReportStoreOptions = {}) {
    this.#directory = options.directory ?? (() => extensionStateDir("reports"));
    this.#exists = options.exists ?? existsSync;
    this.#readText = options.readText ?? ((path) => readFileSync(path, "utf8"));
    this.#appendText = options.appendText ?? ((path, text) => appendFileSync(path, text, "utf8"));
    this.#writeText = options.writeText ?? ((path, text) => writeFileSync(path, text, "utf8"));
    this.#rename = options.rename ?? renameSync;
  }

  path(): string {
    return join(this.#directory(), "reports.jsonl");
  }

  read(): ReportRecord[] {
    return this.readStored().filter(isReportRecord);
  }

  readStored(): StoredReportRecord[] {
    const path = this.path();
    if (!this.#exists(path)) return [];
    const records: StoredReportRecord[] = [];
    for (const line of this.#readText(path).split("\n")) {
      if (line.trim() === "") continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (isReportRecord(parsed) || isStructuredReportRecord(parsed)) records.push(parsed);
      } catch {
        // A corrupt line loses one report, never the board.
      }
    }
    return records;
  }

  append(record: ReportRecord): void {
    this.#appendText(this.path(), `${JSON.stringify(record)}\n`);
  }

  appendStructured(record: StructuredReportRecord): void {
    if (screenDraftSecrets(record).length > 0)
      throw new Error("report draft contains likely credential");
    this.#appendText(this.path(), `${JSON.stringify(record)}\n`);
  }

  /** Replace through a sibling temporary file so interruptions cannot truncate the log. */
  write(records: readonly StoredReportRecord[]): void {
    const path = this.path();
    const body = records.map((record) => JSON.stringify(record)).join("\n");
    const temporary = `${path}.tmp`;
    this.#writeText(temporary, body === "" ? "" : `${body}\n`);
    this.#rename(temporary, path);
  }
}

const defaultStore = new ReportStore();

export function reportsPath(): string {
  return defaultStore.path();
}
export function readReports(): ReportRecord[] {
  return defaultStore.read();
}
export function readStoredReports(): StoredReportRecord[] {
  return defaultStore.readStored();
}
export function appendReport(record: ReportRecord): void {
  defaultStore.append(record);
}
export function appendStructuredReport(record: StructuredReportRecord): void {
  defaultStore.appendStructured(record);
}
export function writeReports(records: readonly StoredReportRecord[]): void {
  defaultStore.write(records);
}
export function openReports<T extends StoredReportRecord>(records: readonly T[]): T[] {
  return records.filter((record) => record.archivedAt === undefined);
}
export function archivedReports<T extends StoredReportRecord>(records: readonly T[]): T[] {
  return records.filter((record) => record.archivedAt !== undefined);
}
