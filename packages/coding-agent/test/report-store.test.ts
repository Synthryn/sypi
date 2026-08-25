import { describe, expect, it } from "vitest";
import {
  archivedReports,
  openReports,
  ReportStore,
  type ReportRecord,
  type StoredReportRecord,
} from "../src/core/report-store.ts";

interface MemoryFiles {
  readonly files: Map<string, string>;
  readonly renames: Array<readonly [string, string]>;
  readonly writes: Array<{
    readonly path: string;
    readonly encoding: string;
    readonly flag: string;
    readonly mode: number;
  }>;
}

function memoryStore(initial = ""): { readonly store: ReportStore; readonly memory: MemoryFiles } {
  const files = new Map<string, string>();
  if (initial !== "") files.set("/state/reports/reports.jsonl", initial);
  const renames: Array<readonly [string, string]> = [];
  const writes: MemoryFiles["writes"] = [];
  let temporaryIndex = 0;
  return {
    memory: { files, renames, writes },
    store: new ReportStore({
      directory: () => "/state/reports",
      exists: (path) => files.has(path),
      readText: (path) => files.get(path) ?? "",
      appendText: (path, text) => files.set(path, `${files.get(path) ?? ""}${text}`),
      writeText: (path, text, options) => {
        if (files.has(path)) throw new Error(`exclusive file exists: ${path}`);
        writes.push({ path, ...options });
        files.set(path, text);
      },
      rename: (source, destination) => {
        renames.push([source, destination]);
        const text = files.get(source);
        if (text !== undefined) files.set(destination, text);
        files.delete(source);
      },
      remove: (path) => files.delete(path),
      temporaryPath: (path) => `${path}.test-${(temporaryIndex += 1)}.tmp`,
      withLock: (_path, body) => body(),
    }),
  };
}

const legacy: ReportRecord = { id: "legacy", createdAt: 1, text: "board froze", cwd: "/project" };
const structured = {
  version: 2 as const,
  id: "draft",
  createdAt: 2,
  kind: "bug" as const,
  title: "board froze",
  observed: "it no longer accepted input",
  expected: "it accepts input",
  steps: "1. open board",
  impact: "blocked" as const,
};

describe("report store", () => {
  it("uses the reports domain JSONL path and accepts legacy plus structured entries", () => {
    const { store } = memoryStore(`${JSON.stringify(legacy)}\n${JSON.stringify(structured)}\n`);
    expect(store.path()).toBe("/state/reports/reports.jsonl");
    expect(store.readStored()).toEqual([legacy, structured]);
    expect(store.read()).toEqual([legacy]);
  });

  it("reports malformed line diagnostics and refuses structured drafts containing credentials", () => {
    const { store } = memoryStore(`not json\n${JSON.stringify(legacy)}\n{"id":"partial"}\n`);
    expect(store.readStoredWithDiagnostics()).toEqual({
      records: [legacy],
      diagnostics: [
        { line: 1, reason: expect.stringContaining("invalid JSON") },
        { line: 3, reason: "unsupported report record" },
      ],
    });
    expect(() =>
      store.appendStructured({
        ...structured,
        observed: "x-api-key: not-a-real-secret-but-long-enough",
      }),
    ).toThrow("report draft contains likely credential");
  });

  it("appends exact JSONL bytes and rewrites through unique private temporary siblings", () => {
    const { store, memory } = memoryStore();
    store.append(legacy);
    store.appendStructured(structured);
    expect(memory.files.get(store.path())).toBe(
      `${JSON.stringify(legacy)}\n${JSON.stringify(structured)}\n`,
    );
    const replacement: readonly StoredReportRecord[] = [{ ...legacy, archivedAt: 3 }];
    store.write(replacement);
    expect(memory.files.get(store.path())).toBe(`${JSON.stringify(replacement[0])}\n`);
    expect(memory.renames).toEqual([
      ["/state/reports/reports.jsonl.test-1.tmp", "/state/reports/reports.jsonl"],
    ]);
    expect(memory.writes).toEqual([
      {
        path: "/state/reports/reports.jsonl.test-1.tmp",
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      },
    ]);
  });

  it("keeps open and archived filtering generic and preserves an empty rewrite", () => {
    const { store, memory } = memoryStore();
    const records = [legacy, { ...legacy, id: "archived", archivedAt: 3 }];
    expect(openReports(records)).toEqual([legacy]);
    expect(archivedReports(records)).toEqual([records[1]]);
    store.write([]);
    expect(memory.files.get(store.path())).toBe("");
  });

  it("rereads under the mutation lock so a concurrent append is not overwritten", () => {
    const { store } = memoryStore(`${JSON.stringify(legacy)}\n`);
    const stale = store.readStored();
    const concurrent = { ...legacy, id: "concurrent" };
    store.append(concurrent);

    store.update((records) => records.filter((record) => record.id !== stale[0]?.id));

    expect(store.readStored()).toEqual([concurrent]);
  });

  it("preserves malformed lines while atomically updating valid records", () => {
    const malformed = "{not-json";
    const { store, memory } = memoryStore(`${malformed}\n${JSON.stringify(legacy)}\n`);
    store.update((records) => records.map((record) => ({ ...record, archivedAt: 4 })));

    expect(memory.files.get(store.path())).toBe(
      `${JSON.stringify({ ...legacy, archivedAt: 4 })}\n${malformed}\n`,
    );
    expect(store.readStoredWithDiagnostics().diagnostics).toEqual([
      { line: 2, reason: expect.stringContaining("invalid JSON") },
    ]);
  });

  it("cleans a failed temporary write and retains both write and cleanup failures", () => {
    const writeFailure = new Error("write failed");
    const cleanupFailure = new Error("cleanup failed");
    const store = new ReportStore({
      directory: () => "/state/reports",
      exists: () => false,
      readText: () => "",
      appendText: () => undefined,
      writeText: () => {
        throw writeFailure;
      },
      rename: () => undefined,
      remove: () => {
        throw cleanupFailure;
      },
      temporaryPath: (path) => `${path}.unique.tmp`,
      withLock: (_path, body) => body(),
    });

    let caught: unknown;
    try {
      store.write([legacy]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AggregateError);
    if (!(caught instanceof AggregateError)) throw new Error("expected aggregate failure");
    expect(caught.errors).toEqual([writeFailure, cleanupFailure]);
  });
});
