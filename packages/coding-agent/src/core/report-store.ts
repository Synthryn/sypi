/** JSONL persistence for user-authored reports. */
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import lockfile from "proper-lockfile";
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

export interface ReportStoreDiagnostic {
  readonly line: number;
  readonly reason: string;
}

export interface ReportStoreReadResult {
  readonly records: StoredReportRecord[];
  readonly diagnostics: ReportStoreDiagnostic[];
}

interface ReportDocument extends ReportStoreReadResult {
  readonly malformedLines: string[];
}

interface ExclusiveWriteOptions {
  readonly encoding: "utf8";
  readonly flag: "wx";
  readonly mode: 0o600;
}

type ReportStoreLock = <T>(path: string, body: () => T) => T;

export interface ReportStoreOptions {
  readonly directory?: () => string;
  readonly exists?: (path: string) => boolean;
  readonly readText?: (path: string) => string;
  readonly appendText?: (path: string, text: string) => void;
  readonly writeText?: (path: string, text: string, options: ExclusiveWriteOptions) => void;
  readonly rename?: (source: string, destination: string) => void;
  readonly remove?: (path: string) => void;
  readonly temporaryPath?: (path: string) => string;
  readonly withLock?: ReportStoreLock;
}

const LOCK_WAIT_MS = 2_000;
const LOCK_RETRY_MS = 15;
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

function acquireReportLock(path: string): () => void {
  const deadline = Date.now() + LOCK_WAIT_MS;
  let contention: unknown;
  for (;;) {
    try {
      return lockfile.lockSync(path, {
        lockfilePath: `${path}.lock`,
        realpath: false,
      });
    } catch (error) {
      if (errorCode(error) !== "ELOCKED") throw error;
      contention = error;
      if (Date.now() >= deadline) throw contention;
      Atomics.wait(sleepBuffer, 0, 0, LOCK_RETRY_MS);
    }
  }
}

function withReportLock<T>(path: string, body: () => T): T {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (!existsSync(path)) writeFileSync(path, "", { encoding: "utf8", flag: "a", mode: 0o600 });
  const release = acquireReportLock(path);
  let result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: unknown };
  try {
    result = { ok: true, value: body() };
  } catch (error) {
    result = { ok: false, error };
  }
  try {
    release();
  } catch (releaseError) {
    if (!result.ok) {
      const aggregate = new AggregateError(
        [result.error, releaseError],
        `report operation and lock release failed for ${path}`,
        { cause: releaseError },
      );
      throw aggregate;
    }
    throw releaseError;
  }
  if (!result.ok) throw result.error;
  return result.value;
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

function malformedReason(error: unknown): string {
  return error instanceof Error ? `invalid JSON: ${error.message}` : "invalid JSON";
}

/** Owns the reports JSONL contract while allowing hermetic storage tests. */
export class ReportStore {
  readonly #directory: () => string;
  readonly #exists: (path: string) => boolean;
  readonly #readText: (path: string) => string;
  readonly #appendText: (path: string, text: string) => void;
  readonly #writeText: (path: string, text: string, options: ExclusiveWriteOptions) => void;
  readonly #rename: (source: string, destination: string) => void;
  readonly #remove: (path: string) => void;
  readonly #temporaryPath: (path: string) => string;
  readonly #withLock: ReportStoreLock;

  constructor(options: ReportStoreOptions = {}) {
    this.#directory = options.directory ?? (() => extensionStateDir("reports"));
    this.#exists = options.exists ?? existsSync;
    this.#readText = options.readText ?? ((path) => readFileSync(path, "utf8"));
    this.#appendText =
      options.appendText ??
      ((path, text) => appendFileSync(path, text, { encoding: "utf8", mode: 0o600 }));
    this.#writeText =
      options.writeText ?? ((path, text, writeOptions) => writeFileSync(path, text, writeOptions));
    this.#rename = options.rename ?? renameSync;
    this.#remove = options.remove ?? ((path) => rmSync(path, { force: true }));
    this.#temporaryPath =
      options.temporaryPath ?? ((path) => `${path}.${process.pid}.${randomUUID()}.tmp`);
    this.#withLock = options.withLock ?? withReportLock;
  }

  path(): string {
    return join(this.#directory(), "reports.jsonl");
  }

  read(): ReportRecord[] {
    return this.readStored().filter(isReportRecord);
  }

  readStored(): StoredReportRecord[] {
    return this.readStoredWithDiagnostics().records;
  }

  readStoredWithDiagnostics(): ReportStoreReadResult {
    const { records, diagnostics } = this.#readDocument();
    return { records, diagnostics };
  }

  #readDocument(): ReportDocument {
    const path = this.path();
    if (!this.#exists(path)) return { records: [], diagnostics: [], malformedLines: [] };
    const records: StoredReportRecord[] = [];
    const diagnostics: ReportStoreDiagnostic[] = [];
    const malformedLines: string[] = [];
    const lines = this.#readText(path).split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      if (line.trim() === "") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        diagnostics.push({ line: index + 1, reason: malformedReason(error) });
        malformedLines.push(line);
        continue;
      }
      if (isReportRecord(parsed) || isStructuredReportRecord(parsed)) {
        records.push(parsed);
      } else {
        diagnostics.push({ line: index + 1, reason: "unsupported report record" });
        malformedLines.push(line);
      }
    }
    return { records, diagnostics, malformedLines };
  }

  append(record: ReportRecord): void {
    this.#append(JSON.stringify(record));
  }

  appendStructured(record: StructuredReportRecord): void {
    if (screenDraftSecrets(record).length > 0)
      throw new Error("report draft contains likely credential");
    this.#append(JSON.stringify(record));
  }

  #append(line: string): void {
    const path = this.path();
    this.#withLock(path, () => this.#appendText(path, `${line}\n`));
  }

  /** Replace through a private sibling temporary file so interruptions cannot truncate the log. */
  write(records: readonly StoredReportRecord[]): void {
    const path = this.path();
    this.#withLock(path, () => this.#writeUnlocked(path, records, []));
  }

  update(
    transform: (records: readonly StoredReportRecord[]) => readonly StoredReportRecord[],
  ): StoredReportRecord[] {
    const path = this.path();
    return this.#withLock(path, () => {
      const current = this.#readDocument();
      const records = [...transform(current.records)];
      this.#writeUnlocked(path, records, current.malformedLines);
      return records;
    });
  }

  #writeUnlocked(
    path: string,
    records: readonly StoredReportRecord[],
    malformedLines: readonly string[],
  ): void {
    const lines = [...records.map((record) => JSON.stringify(record)), ...malformedLines];
    const body = lines.length === 0 ? "" : `${lines.join("\n")}\n`;
    const temporary = this.#temporaryPath(path);
    try {
      this.#writeText(temporary, body, { encoding: "utf8", flag: "wx", mode: 0o600 });
      this.#rename(temporary, path);
    } catch (operationError) {
      try {
        this.#remove(temporary);
      } catch (cleanupError) {
        const aggregate = new AggregateError(
          [operationError, cleanupError],
          `report rewrite and temporary cleanup failed for ${path}`,
          { cause: cleanupError },
        );
        throw aggregate;
      }
      throw operationError;
    }
  }
}

const defaultStore = new ReportStore();

export function reportsPath(): string {
  return defaultStore.path();
}
export function readReports(): ReportRecord[] {
  return defaultStore.read();
}
export function readStoredReports(
  onDiagnostic?: (diagnostic: ReportStoreDiagnostic) => void,
): StoredReportRecord[] {
  const result = defaultStore.readStoredWithDiagnostics();
  if (onDiagnostic !== undefined) {
    for (const diagnostic of result.diagnostics) onDiagnostic(diagnostic);
  }
  return result.records;
}
export function readStoredReportsWithDiagnostics(): ReportStoreReadResult {
  return defaultStore.readStoredWithDiagnostics();
}
export function appendReport(record: ReportRecord): void {
  defaultStore.append(record);
}
export function appendStructuredReport(record: StructuredReportRecord): void {
  defaultStore.appendStructured(record);
}
export function writeReports(
  records:
    | readonly StoredReportRecord[]
    | ((current: readonly StoredReportRecord[]) => readonly StoredReportRecord[]),
): void {
  if (typeof records === "function") {
    defaultStore.update(records);
    return;
  }
  defaultStore.write(records);
}
export function updateReports(
  transform: (records: readonly StoredReportRecord[]) => readonly StoredReportRecord[],
): StoredReportRecord[] {
  return defaultStore.update(transform);
}
export function openReports<T extends StoredReportRecord>(records: readonly T[]): T[] {
  return records.filter((record) => record.archivedAt === undefined);
}
export function archivedReports<T extends StoredReportRecord>(records: readonly T[]): T[] {
  return records.filter((record) => record.archivedAt !== undefined);
}
