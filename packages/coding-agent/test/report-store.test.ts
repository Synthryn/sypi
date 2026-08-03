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
}

function memoryStore(initial = ""): { readonly store: ReportStore; readonly memory: MemoryFiles } {
  const files = new Map<string, string>();
  if (initial !== "") files.set("/state/reports/reports.jsonl", initial);
  const renames: Array<readonly [string, string]> = [];
  return {
    memory: { files, renames },
    store: new ReportStore({
      directory: () => "/state/reports",
      exists: (path) => files.has(path),
      readText: (path) => files.get(path) ?? "",
      appendText: (path, text) => files.set(path, `${files.get(path) ?? ""}${text}`),
      writeText: (path, text) => files.set(path, text),
      rename: (source, destination) => {
        renames.push([source, destination]);
        const text = files.get(source);
        if (text !== undefined) files.set(destination, text);
        files.delete(source);
      },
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

  it("skips malformed lines and refuses structured drafts containing credentials", () => {
    const { store } = memoryStore(`not json\n${JSON.stringify(legacy)}\n{"id":"partial"}\n`);
    expect(store.readStored()).toEqual([legacy]);
    expect(() =>
      store.appendStructured({
        ...structured,
        observed: "x-api-key: not-a-real-secret-but-long-enough",
      }),
    ).toThrow("report draft contains likely credential");
  });

  it("appends exact JSONL bytes and rewrites through a temporary sibling", () => {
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
      ["/state/reports/reports.jsonl.tmp", "/state/reports/reports.jsonl"],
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
});
