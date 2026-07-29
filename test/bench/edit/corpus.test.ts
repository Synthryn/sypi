/**
 * What the gate checks about the benchmark: that the corpus is well formed, that
 * every recorded solution still produces the tree its case expects, and that the
 * scorer judges the way it claims to. No model, no network, no credits - the
 * benchmark run itself is `npm run bench:edit` and is never collected here.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { EDIT_KINDS } from "../../../extensions/sypi-edit/schema.ts";
import { kindsFromArgs, recordedCandidate } from "./candidates.ts";
import { type EDIT_CATEGORIES, loadCorpus, materialize, validateCase } from "./corpus.ts";
import { argsFromEnv, candidatesFor, render, runBench } from "./run.ts";
import { aggregate, type CandidateRun, compareText, scoreCase, scoreTree } from "./score.ts";

const corpus = loadCorpus();

describe("edit corpus", () => {
  it("carries cases", () => {
    expect(corpus.length).toBeGreaterThan(0);
  });

  it.each(corpus.map((editCase) => [editCase.id, editCase] as const))(
    "%s is a well-formed case",
    (_id, editCase) => {
      expect(validateCase(editCase)).toEqual([]);
    },
  );

  it.each(corpus.map((editCase) => [editCase.id, editCase] as const))(
    "%s is solved exactly by its recorded solution",
    async (_id, editCase) => {
      const candidate = recordedCandidate();
      const support = await candidate.supports(editCase);
      if (!support.ok) return; // an absent external parser is not a corpus defect

      const workdir = mkdtempSync(join(tmpdir(), "sypi-edit-corpus-"));
      try {
        materialize(editCase, workdir);
        const run = await candidate.run(editCase, workdir);
        const score = scoreCase(editCase, run, workdir);
        expect(score.notes.join("\n")).not.toContain("could not be applied");
        expect(score.tier, score.diff ?? "").toBe("exact");
        expect(score.wrongKind).toBe(false);
      } finally {
        rmSync(workdir, { recursive: true, force: true });
      }
    },
  );

  it("covers every edit kind", () => {
    const covered = new Set(corpus.flatMap((editCase) => editCase.expectedKinds));
    expect([...EDIT_KINDS].filter((kind) => !covered.has(kind))).toEqual([]);
  });

  it("draws its fixtures from more than one repository", () => {
    expect(new Set(corpus.map((editCase) => editCase.repo)).size).toBeGreaterThan(1);
  });

  it("covers the editing situations the corpus was built for", () => {
    const covered = new Set(corpus.map((editCase) => editCase.category));
    for (const category of ["single-line", "in-function", "new-file", "new-method", "multi-file"]) {
      expect(covered.has(category as (typeof EDIT_CATEGORIES)[number])).toBe(true);
    }
  });

  it("records why every case exists", () => {
    for (const editCase of corpus) expect(editCase.why.length).toBeGreaterThan(20);
  });
});

describe("edit scoring", () => {
  it("calls byte-identical files exact", () => {
    expect(compareText("a\nb\n", "a\nb\n").tier).toBe("exact");
  });

  it("calls a line-ending difference exact", () => {
    expect(compareText("a\nb\n", "a\r\nb\r\n").tier).toBe("exact");
  });

  it("separates a whitespace-only difference from a correct edit", () => {
    const score = compareText(
      "function f() {\n    return 1;\n}\n",
      "function f() {\n  return 1;\n}\n",
    );
    expect(score.tier).toBe("whitespace");
    expect(score.indentDistance).toBe(2);
  });

  it("calls a content difference a mismatch", () => {
    expect(compareText("return 1;\n", "return 2;\n").tier).toBe("mismatch");
  });

  it("fails a tree that is missing a file", () => {
    const { expected, actual } = trees({ "a.ts": "one\n", "b.ts": "two\n" }, { "a.ts": "one\n" });
    const score = scoreTree(expected, actual);
    expect(score.missingFiles).toEqual(["b.ts"]);
    expect(score.tier).toBe("mismatch");
  });

  it("fails a tree that left an extra file behind", () => {
    const { expected, actual } = trees(
      { "a.ts": "one\n" },
      { "a.ts": "one\n", "a.ts.orig": "one\n" },
    );
    const score = scoreTree(expected, actual);
    expect(score.unexpectedFiles).toEqual(["a.ts.orig"]);
    expect(score.tier).toBe("mismatch");
  });

  it("counts a kind outside the case as a wrong kind", () => {
    const editCase = corpus.find((entry) => entry.expectedKinds.includes("anchor"));
    if (editCase === undefined) throw new Error("corpus has no anchor case");
    const run: CandidateRun = {
      calls: [{ tool: "edit", kinds: ["rewrite"], ok: true }],
      notes: [],
      durationMs: 1,
    };
    const workdir = mkdtempSync(join(tmpdir(), "sypi-edit-wrongkind-"));
    try {
      materialize(editCase, workdir);
      expect(scoreCase(editCase, run, workdir).wrongKind).toBe(true);
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });

  it("reads the kinds a call sent from its arguments", () => {
    expect(kindsFromArgs({ edits: [{ kind: "anchor" }, { kind: "create" }] })).toEqual([
      "anchor",
      "create",
    ]);
    expect(kindsFromArgs({ path: "a.ts" })).toEqual([]);
    expect(kindsFromArgs(undefined)).toEqual([]);
  });

  it("aggregates rates over cases, not over calls", () => {
    const metrics = aggregate([
      syntheticScore({ success: true, wrongKind: false, calls: 1 }),
      syntheticScore({ success: false, wrongKind: true, calls: 3 }),
    ]);
    expect(metrics.successRate).toBe(0.5);
    expect(metrics.wrongKindRate).toBe(0.5);
    expect(metrics.meanCalls).toBe(2);
  });
});

function trees(
  expectedFiles: Record<string, string>,
  actualFiles: Record<string, string>,
): { expected: string; actual: string } {
  const root = mkdtempSync(join(tmpdir(), "sypi-edit-trees-"));
  const expected = join(root, "expected");
  const actual = join(root, "actual");
  for (const [dir, files] of [
    [expected, expectedFiles],
    [actual, actualFiles],
  ] as const) {
    for (const [name, text] of Object.entries(files)) {
      const path = join(dir, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  }
  return { expected, actual };
}

function syntheticScore(fields: {
  success: boolean;
  wrongKind: boolean;
  calls: number;
}): ReturnType<typeof scoreCase> {
  return {
    id: "synthetic",
    category: "single-line",
    difficulty: "easy",
    success: fields.success,
    tier: fields.success ? "exact" : "mismatch",
    missingFiles: [],
    unexpectedFiles: [],
    files: [],
    indentDistance: 0,
    stats: { linesChanged: 0, charsChanged: 0 },
    calls: fields.calls,
    editsSent: fields.calls,
    kindsUsed: [],
    wrongKind: fields.wrongKind,
    failedCalls: 0,
    durationMs: 0,
    notes: [],
    diff: undefined,
  };
}

/** Guards the promise the README makes: the corpus is data, not generated code. */
it("keeps every case's prompt in its own file", () => {
  for (const editCase of corpus) {
    expect(readFileSync(join(editCase.dir, "prompt.md"), "utf8").trim()).toBe(editCase.prompt);
  }
});

describe("edit bench options", () => {
  it("drives no model unless asked", () => {
    const args = argsFromEnv({});
    expect(args.live).toBe(false);
    expect(candidatesFor(args).map((candidate) => candidate.name)).toEqual(["recorded"]);
  });

  it("adds both tool shapes to the roster for a live run", () => {
    const names = candidatesFor(argsFromEnv({ EDIT_BENCH_LIVE: "1" })).map((c) => c.name);
    expect(names).toEqual(["recorded", "unified-model", "builtin-model"]);
  });

  it("says plainly that a run with no model measured nothing", () => {
    const table = render({ results: [], skipped: [], live: false }, false);
    expect(table).toContain("no model ran");
    expect(table).toContain("unmeasured");
  });

  it("drops the caveat once a model ran", () => {
    expect(render({ results: [], skipped: [], live: true }, false)).not.toContain("no model ran");
  });

  // Drives the matrix itself over one case, so the command the ticket promises is
  // one command away is known to work without a model ever being asked for.
  it("runs the matrix over one case and reports it", async () => {
    const single = corpus.filter((editCase) => editCase.id === "single-line-timeout");
    const report = await runBench(argsFromEnv({ EDIT_BENCH_ONLY: "single-line-timeout" }), single);
    expect(report.live).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.metrics.successRate).toBe(1);
    expect(report.results[0]?.metrics.wrongKindRate).toBe(0);
    expect(render(report, false)).toContain("recorded");
    expect(JSON.parse(render(report, true))).toMatchObject({ live: false });
  });
});
