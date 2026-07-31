import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyEdits } from "../extensions/sypi-edit/apply.ts";
import type { Edit } from "../extensions/sypi-edit/schema.ts";
import {
  renderEditFormatReport,
  summarizeEditFormats,
  type EditFormatRun,
} from "./edit-benchmark-report.ts";

interface Fixture {
  readonly id: string;
  readonly prompt: string;
  readonly input: Readonly<Record<string, string>>;
  readonly expected: Readonly<Record<string, string>>;
  readonly edits: readonly Edit[];
}

const fixtures = [
  {
    id: "single-line-timeout",
    prompt: "Increase the request timeout to thirty seconds.",
    input: { "src/client.ts": "export const TIMEOUT_MS = 5000;\n" },
    expected: { "src/client.ts": "export const TIMEOUT_MS = 30000;\n" },
    edits: [
      {
        kind: "anchor",
        path: "src/client.ts",
        anchor: "export const TIMEOUT_MS = 5000;",
        text: "export const TIMEOUT_MS = 30000;",
      },
    ],
  },
  {
    id: "in-function-median",
    prompt: "Change the second aggregate helper so it returns the middle value.",
    input: {
      "src/stats.ts":
        "export function total(values: number[]): number {\n" +
        "  const total = values.reduce((sum, value) => sum + value, 0);\n" +
        "  return total / values.length;\n" +
        "}\n\n" +
        "export function median(values: number[]): number {\n" +
        "  const total = values.reduce((sum, value) => sum + value, 0);\n" +
        "  return total / values.length;\n" +
        "}\n",
    },
    expected: {
      "src/stats.ts":
        "export function total(values: number[]): number {\n" +
        "  const total = values.reduce((sum, value) => sum + value, 0);\n" +
        "  return total / values.length;\n" +
        "}\n\n" +
        "export function median(values: number[]): number {\n" +
        "  const sorted = [...values].toSorted((a, b) => a - b);\n" +
        "  const middle = Math.floor(sorted.length / 2);\n" +
        "  return sorted[middle] ?? 0;\n" +
        "}\n",
    },
    edits: [
      {
        kind: "range",
        path: "src/stats.ts",
        anchor: "  const total = values.reduce((sum, value) => sum + value, 0);",
        occurrence: 2,
        endAnchor: "  return total / values.length;",
        text:
          "  const sorted = [...values].toSorted((a, b) => a - b);\n" +
          "  const middle = Math.floor(sorted.length / 2);\n" +
          "  return sorted[middle] ?? 0;",
      },
    ],
  },
  {
    id: "new-file-module",
    prompt: "Add a clamp helper module for callers to import.",
    input: { "src/index.ts": 'export * from "./parse.ts";\n', "src/parse.ts": "export {};\n" },
    expected: {
      "src/clamp.ts":
        "export function clamp(value: number, low: number, high: number): number {\n" +
        "  if (value < low) return low;\n" +
        "  if (value > high) return high;\n" +
        "  return value;\n" +
        "}\n",
      "src/index.ts": 'export * from "./parse.ts";\n',
      "src/parse.ts": "export {};\n",
    },
    edits: [
      {
        kind: "create",
        path: "src/clamp.ts",
        content:
          "export function clamp(value: number, low: number, high: number): number {\n" +
          "  if (value < low) return low;\n" +
          "  if (value > high) return high;\n" +
          "  return value;\n" +
          "}\n",
      },
    ],
  },
  {
    id: "new-method-peek",
    prompt: "Give the queue a non-mutating way to inspect its next item.",
    input: {
      "src/queue.ts":
        "export class Queue<T> {\n" +
        "  private readonly items: T[] = [];\n\n" +
        "  push(value: T): void {\n" +
        "    this.items.push(value);\n" +
        "  }\n\n" +
        "  shift(): T | undefined {\n" +
        "    return this.items.shift();\n" +
        "  }\n" +
        "}\n",
    },
    expected: {
      "src/queue.ts":
        "export class Queue<T> {\n" +
        "  private readonly items: T[] = [];\n\n" +
        "  push(value: T): void {\n" +
        "    this.items.push(value);\n" +
        "  }\n\n" +
        "  shift(): T | undefined {\n" +
        "    return this.items.shift();\n" +
        "  }\n\n" +
        "  peek(): T | undefined {\n" +
        "    return this.items[0];\n" +
        "  }\n" +
        "}\n",
    },
    edits: [
      {
        kind: "insert",
        path: "src/queue.ts",
        anchor: "  }",
        occurrence: 2,
        text: "\n  peek(): T | undefined {\n    return this.items[0];\n  }",
      },
    ],
  },
  {
    id: "multi-file-version",
    prompt: "Move the three endpoint declarations to version two.",
    input: {
      "src/invoices.ts": "export const invoicesEndpoint = `/v1/invoices`;\n",
      "src/orders.ts": "export const ordersEndpoint = `/v1/orders`;\n",
      "src/users.ts": "export const usersEndpoint = `/v1/users`;\n",
    },
    expected: {
      "src/invoices.ts": "export const invoicesEndpoint = `/v2/invoices`;\n",
      "src/orders.ts": "export const ordersEndpoint = `/v2/orders`;\n",
      "src/users.ts": "export const usersEndpoint = `/v2/users`;\n",
    },
    edits: [
      {
        kind: "anchor",
        path: "src/users.ts",
        anchor: "export const usersEndpoint = `/v1/users`;",
        text: "export const usersEndpoint = `/v2/users`;",
      },
      {
        kind: "anchor",
        path: "src/orders.ts",
        anchor: "export const ordersEndpoint = `/v1/orders`;",
        text: "export const ordersEndpoint = `/v2/orders`;",
      },
      {
        kind: "anchor",
        path: "src/invoices.ts",
        anchor: "export const invoicesEndpoint = `/v1/invoices`;",
        text: "export const invoicesEndpoint = `/v2/invoices`;",
      },
    ],
  },
] as const satisfies readonly Fixture[];

const roots: string[] = [];

function tree(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const visit = (relative: string): void => {
    const directory = join(root, relative);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) result[path] = readFileSync(join(root, path), "utf8");
    }
  };
  visit("");
  return result;
}

function writeTree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

function score(
  expected: Readonly<Record<string, string>>,
  actual: Record<string, string>,
): string[] {
  const problems: string[] = [];
  const expectedPaths = Object.keys(expected).toSorted();
  const actualPaths = Object.keys(actual).toSorted();
  for (const path of expectedPaths) {
    if (!(path in actual)) problems.push(`missing ${path}`);
    else if (expected[path]?.replace(/\r\n?/gu, "\n") !== actual[path]?.replace(/\r\n?/gu, "\n")) {
      problems.push(`mismatch ${path}`);
    }
  }
  for (const path of actualPaths) if (!(path in expected)) problems.push(`unexpected ${path}`);
  return problems;
}

async function replay(fixture: Fixture, format: "batch" | "single-edit"): Promise<EditFormatRun> {
  const root = mkdtempSync(join(tmpdir(), "sypi-edit-benchmark-"));
  roots.push(root);
  writeTree(root, fixture.input);
  const calls = format === "batch" ? [fixture.edits] : fixture.edits.map((edit) => [edit] as const);
  let applied = true;
  for (const edits of calls) {
    const result = await applyEdits(edits, {
      cwd: root,
      recoveryDir: join(root, ".recovery"),
    });
    applied &&= result.ok;
  }
  return {
    format,
    exact: applied && score(fixture.expected, tree(root)).length === 0,
    calls: calls.length,
    edits: fixture.edits.length,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("deterministic edit benchmark fixtures", () => {
  it("covers the required edit situations without naming a tool kind in prompts", () => {
    expect(fixtures.map((fixture) => fixture.id)).toEqual([
      "single-line-timeout",
      "in-function-median",
      "new-file-module",
      "new-method-peek",
      "multi-file-version",
    ]);
    for (const fixture of fixtures)
      expect(fixture.prompt).not.toMatch(/\b(anchor|range|insert|create)\b/iu);
  });

  it.each(fixtures)("%s replays exactly through the real edit path", async (fixture) => {
    const root = mkdtempSync(join(tmpdir(), "sypi-edit-benchmark-"));
    roots.push(root);
    writeTree(root, fixture.input);
    const result = await applyEdits(fixture.edits, {
      cwd: root,
      recoveryDir: join(root, ".recovery"),
    });
    expect(result.ok, result.ok ? "" : result.message).toBe(true);
    expect(score(fixture.expected, tree(root))).toEqual([]);
  });

  it("scores missing, extra, and changed files without human judgement", () => {
    expect(score({ "a.ts": "one\n" }, { "a.ts": "one\r\n" })).toEqual([]);
    expect(score({ "a.ts": "one\n" }, { "b.ts": "two\n" })).toEqual([
      "missing a.ts",
      "unexpected b.ts",
    ]);
  });

  it("reports deterministic batch and single-edit baselines across the same corpus", async () => {
    const runs: EditFormatRun[] = [];
    for (const fixture of fixtures) {
      runs.push(await replay(fixture, "batch"));
      runs.push(await replay(fixture, "single-edit"));
    }
    const report = renderEditFormatReport(summarizeEditFormats(runs));
    expect(report).toBe(
      [
        "| format | cases | success | exact | calls/case | edits/case |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
        "| batch | 5 | 100% | 100% | 1.00 | 1.40 |",
        "| single-edit | 5 | 100% | 100% | 1.40 | 1.40 |",
      ].join("\n"),
    );
  });
});
