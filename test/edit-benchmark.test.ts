import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyAstEdits, astParserPresent, runnerIn } from "./bench/edit/candidates.ts";
import type { AstEditParams } from "./bench/edit/schema.ts";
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
  readonly calls: readonly AstEditParams[];
}

const fixtures = [
  {
    id: "single-line-timeout",
    prompt: "Increase the request timeout to thirty seconds.",
    input: { "src/client.ts": "export const TIMEOUT_MS = 5000;\n" },
    expected: { "src/client.ts": "export const TIMEOUT_MS = 30000;\n" },
    calls: [
      {
        op: "apply",
        pattern: "const TIMEOUT_MS = 5000;",
        rewrite: "const TIMEOUT_MS = 30000;",
        lang: "ts",
        paths: ["src/client.ts"],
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
    calls: [
      {
        op: "apply",
        pattern:
          "export function median(values: number[]): number {\n" +
          "  const total = values.reduce((sum, value) => sum + value, 0);\n" +
          "  return total / values.length;\n" +
          "}",
        rewrite:
          "export function median(values: number[]): number {\n" +
          "  const sorted = [...values].toSorted((a, b) => a - b);\n" +
          "  const middle = Math.floor(sorted.length / 2);\n" +
          "  return sorted[middle] ?? 0;\n" +
          "}",
        lang: "ts",
        paths: ["src/stats.ts"],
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
    calls: [
      {
        op: "apply",
        pattern:
          "export class Queue<T> {\n" +
          "  private readonly items: T[] = [];\n\n" +
          "  push(value: T): void {\n" +
          "    this.items.push(value);\n" +
          "  }\n\n" +
          "  shift(): T | undefined {\n" +
          "    return this.items.shift();\n" +
          "  }\n" +
          "}",
        rewrite:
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
          "}",
        lang: "ts",
        paths: ["src/queue.ts"],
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
    calls: [
      {
        op: "apply",
        pattern: "export const usersEndpoint = `/v1/users`;",
        rewrite: "export const usersEndpoint = `/v2/users`;",
        lang: "ts",
        paths: ["src/users.ts"],
      },
      {
        op: "apply",
        pattern: "export const ordersEndpoint = `/v1/orders`;",
        rewrite: "export const ordersEndpoint = `/v2/orders`;",
        lang: "ts",
        paths: ["src/orders.ts"],
      },
      {
        op: "apply",
        pattern: "export const invoicesEndpoint = `/v1/invoices`;",
        rewrite: "export const invoicesEndpoint = `/v2/invoices`;",
        lang: "ts",
        paths: ["src/invoices.ts"],
      },
    ],
  },
] as const satisfies readonly Fixture[];

// CI installs no ast-grep (coverage, not a prerequisite — the same stance the
// workflow takes on fd and rg), so the replay tests that drive the real binary
// skip where it is absent instead of failing the gate.
const astGrepPresent = await astParserPresent();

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
  const deps = { cwd: root, run: runnerIn(root) };
  const calls = format === "batch" ? [fixture.calls] : fixture.calls.map((call) => [call] as const);
  let applied = true;
  for (const batch of calls) {
    const result = await applyAstEdits(batch, deps);
    applied &&= result.ok;
  }
  return {
    format,
    succeeded: applied,
    exact: applied && score(fixture.expected, tree(root)).length === 0,
    calls: calls.length,
    edits: fixture.calls.length,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("deterministic edit benchmark fixtures", () => {
  it("covers the required edit situations without naming an op in prompts", () => {
    expect(fixtures.map((fixture) => fixture.id)).toEqual([
      "single-line-timeout",
      "in-function-median",
      "new-method-peek",
      "multi-file-version",
    ]);
    for (const fixture of fixtures)
      expect(fixture.prompt).not.toMatch(/\b(op:)?(search|preview|apply)\b/iu);
  });

  it.skipIf(!astGrepPresent).each(fixtures)(
    "%s replays exactly through the real ast-grep path",
    async (fixture) => {
      const root = mkdtempSync(join(tmpdir(), "sypi-edit-benchmark-"));
      roots.push(root);
      writeTree(root, fixture.input);
      const result = await applyAstEdits(fixture.calls, { cwd: root, run: runnerIn(root) });
      expect(result.ok, result.ok ? "" : result.message).toBe(true);
      expect(score(fixture.expected, tree(root))).toEqual([]);
    },
  );

  it("scores missing, extra, and changed files without human judgement", () => {
    expect(score({ "a.ts": "one\n" }, { "a.ts": "one\r\n" })).toEqual([]);
    expect(score({ "a.ts": "one\n" }, { "b.ts": "two\n" })).toEqual([
      "missing a.ts",
      "unexpected b.ts",
    ]);
  });

  it.skipIf(!astGrepPresent)(
    "reports deterministic batch and single-edit baselines across the same corpus",
    async () => {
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
          "| batch | 4 | 100% | 100% | 1.00 | 1.50 |",
          "| single-edit | 4 | 100% | 100% | 1.50 | 1.50 |",
        ].join("\n"),
      );
    },
  );
});
