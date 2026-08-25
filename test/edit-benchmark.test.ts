import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyAstEdits, astParserPresent, runnerIn } from "./bench/edit/candidates.ts";
import { loadCorpus, type EditCase } from "./bench/edit/corpus.ts";
import {
  renderEditFormatReport,
  summarizeEditFormats,
  type EditFormatRun,
} from "./edit-benchmark-report.ts";

/** The edit situations this gate replays, in report order. */
const CORPUS_CASE_IDS = [
  "single-line-timeout",
  "in-function-median",
  "new-method-peek",
  "multi-file-version",
] as const;

const corpusById = new Map(loadCorpus().map((editCase) => [editCase.id, editCase] as const));

function corpusCase(id: string): EditCase {
  const editCase = corpusById.get(id);
  if (editCase === undefined) throw new Error(`edit corpus has no case ${id}`);
  return editCase;
}

// Loaded from the corpus instead of hand-authored here, so the fixtures the
// bench scores and the ones this gate replays are the same bytes.
const fixtures = CORPUS_CASE_IDS.map(corpusCase);

/** One side of a corpus case as the path-to-text tree `score` compares. */
function corpusTree(editCase: EditCase, side: "input" | "expected"): Record<string, string> {
  const result: Record<string, string> = {};
  const files = side === "input" ? editCase.inputFiles : editCase.expectedFiles;
  for (const file of files) result[file] = readFileSync(join(editCase.dir, side, file), "utf8");
  return result;
}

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

async function replay(editCase: EditCase, format: "batch" | "single-edit"): Promise<EditFormatRun> {
  const root = mkdtempSync(join(tmpdir(), "sypi-edit-benchmark-"));
  roots.push(root);
  writeTree(root, corpusTree(editCase, "input"));
  const deps = { cwd: root, run: runnerIn(root) };
  const calls =
    format === "batch" ? [editCase.solution] : editCase.solution.map((call) => [call] as const);
  let applied = true;
  for (const batch of calls) {
    const result = await applyAstEdits(batch, deps);
    applied &&= result.ok;
  }
  return {
    format,
    succeeded: applied,
    exact: applied && score(corpusTree(editCase, "expected"), tree(root)).length === 0,
    calls: calls.length,
    edits: editCase.solution.length,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("deterministic edit benchmark fixtures", () => {
  it("covers the required edit situations without naming an op in prompts", () => {
    expect(fixtures.map((editCase) => editCase.id)).toEqual([
      "single-line-timeout",
      "in-function-median",
      "new-method-peek",
      "multi-file-version",
    ]);
    for (const editCase of fixtures)
      expect(editCase.prompt).not.toMatch(/\b(op:)?(search|preview|apply)\b/iu);
  });

  it.skipIf(!astGrepPresent).each(fixtures)(
    "%s replays exactly through the real ast-grep path",
    async (editCase) => {
      const root = mkdtempSync(join(tmpdir(), "sypi-edit-benchmark-"));
      roots.push(root);
      writeTree(root, corpusTree(editCase, "input"));
      const result = await applyAstEdits(editCase.solution, { cwd: root, run: runnerIn(root) });
      expect(result.ok, result.ok ? "" : result.message).toBe(true);
      expect(score(corpusTree(editCase, "expected"), tree(root))).toEqual([]);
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
      for (const editCase of fixtures) {
        runs.push(await replay(editCase, "batch"));
        runs.push(await replay(editCase, "single-edit"));
      }
      const report = renderEditFormatReport(summarizeEditFormats(runs));
      expect(report).toBe(
        [
          "| format | cases | success | exact | calls/case | edits/case |",
          "| --- | ---: | ---: | ---: | ---: | ---: |",
          "| batch | 4 | 100% | 100% | 1.00 | 1.75 |",
          "| single-edit | 4 | 100% | 100% | 1.75 | 1.75 |",
        ].join("\n"),
      );
    },
  );
});
