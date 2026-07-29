/**
 * What the gate checks about the benchmark: that the corpus is well formed, that
 * every recorded solution still produces the tree its case expects, and that the
 * scorer judges the way it claims to. No model, no network, no credits - the
 * benchmark run itself is `npm run bench:edit` and is never collected here.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { EDIT_KINDS } from "../../../extensions/sypi-edit/schema.ts";
import type { BenchSession, EditCandidate, OpenSession, SessionOpener } from "./candidates.ts";
import { kindsFromArgs, modelCandidate, recordedCandidate } from "./candidates.ts";
import { type CapClock, type CaseCaps, guardCase } from "./caps.ts";
import {
  assertCorpusUnchanged,
  CORPUS_DIR,
  CorpusMutatedError,
  type EDIT_CATEGORIES,
  fingerprintTree,
  loadCase,
  loadCorpus,
  materialize,
  treeChanges,
  validateCase,
} from "./corpus.ts";
import { argsFromEnv, candidatesFor, render, runBench, runCase } from "./run.ts";
import {
  aggregate,
  type CandidateCall,
  type CandidateRun,
  compareText,
  scoreCase,
  scoreTree,
} from "./score.ts";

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
    exhausted: undefined,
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
    const table = render({ results: [], skipped: [], live: false, caps: TEST_CAPS }, false);
    expect(table).toContain("no model ran");
    expect(table).toContain("unmeasured");
  });

  it("drops the caveat once a model ran", () => {
    const table = render({ results: [], skipped: [], live: true, caps: TEST_CAPS }, false);
    expect(table).not.toContain("no model ran");
  });

  it("reads both caps from the environment and falls back on nonsense", () => {
    const set = argsFromEnv({ EDIT_BENCH_MAX_CALLS: "7", EDIT_BENCH_CASE_MS: "5000" }).caps;
    expect(set).toEqual({ maxCalls: 7, maxMs: 5000 });

    const fallback = argsFromEnv({ EDIT_BENCH_MAX_CALLS: "0", EDIT_BENCH_CASE_MS: "later" }).caps;
    expect(fallback.maxCalls).toBeGreaterThan(0);
    expect(fallback.maxMs).toBeGreaterThan(0);
  });

  it("states the caps a live run was made under", () => {
    const table = render({ results: [], skipped: [], live: true, caps: TEST_CAPS }, false);
    expect(table).toContain(`caps: ${TEST_CAPS.maxCalls} calls`);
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

const TEST_CAPS: CaseCaps = { maxCalls: 3, maxMs: 50 };

/** A clock that never fires, for the assertions that are about the call cap only. */
const idleClock: CapClock = {
  after: () => () => {},
};

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let settle: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: () => settle?.() };
}

/**
 * A session that emits tool calls until something stops it - the failure the
 * caps exist for, with the model and its credits taken out.
 */
function loopingSession(record: (call: CandidateCall) => void): OpenSession & { aborted: boolean } {
  const state = { aborted: false, disposed: false };
  const session: BenchSession = {
    async prompt() {
      while (!state.aborted) {
        record({ tool: "edit", kinds: ["anchor"], ok: false });
        await Promise.resolve();
      }
    },
    async waitForIdle() {},
    async abort() {
      state.aborted = true;
    },
  };
  return {
    session,
    dispose: async () => {
      state.disposed = true;
    },
    get aborted(): boolean {
      return state.aborted;
    },
  };
}

const CAP_CASE = corpus[0] as (typeof corpus)[number];

describe("edit bench per-case caps", () => {
  it("stops at the call cap and names it", () => {
    let stops = 0;
    const guard = guardCase(TEST_CAPS, () => (stops += 1), idleClock);
    for (let call = 0; call < 5; call += 1) guard.recordCall();
    expect(guard.reason()).toBe("calls");
    // Calls still arriving from work in flight must not re-stop the session.
    expect(stops).toBe(1);
    guard.release();
  });

  it("leaves a case under both caps unexhausted", () => {
    const guard = guardCase(TEST_CAPS, () => {}, idleClock);
    guard.recordCall();
    expect(guard.reason()).toBeUndefined();
    guard.release();
  });

  it("stops on the wall-time cap and resolves the case", async () => {
    let fire: (() => void) | undefined;
    const clock: CapClock = {
      after: (_ms, run) => {
        fire = run;
        return () => {};
      },
    };
    let stops = 0;
    const guard = guardCase(TEST_CAPS, () => (stops += 1), clock);
    fire?.();
    await guard.deadline;
    expect(guard.reason()).toBe("time");
    expect(stops).toBe(1);
  });

  it("disarms the wall-time cap when a case finishes first", () => {
    let disarmed = false;
    const clock: CapClock = {
      after: () => () => {
        disarmed = true;
      },
    };
    guardCase(TEST_CAPS, () => {}, clock).release();
    expect(disarmed).toBe(true);
  });

  it("aborts a looping session at the call cap and reports it exhausted", async () => {
    let opened: ReturnType<typeof loopingSession> | undefined;
    const open: SessionOpener = async (_options, _workdir, record) => {
      opened = loopingSession(record);
      return opened;
    };
    const candidate = modelCandidate(
      { name: "looping", model: "fake/model", shape: "unified", caps: TEST_CAPS },
      open,
      idleClock,
    );

    const run = await candidate.run(CAP_CASE, "/nonexistent-workdir");
    expect(run.exhausted).toBe("calls");
    expect(run.calls.length).toBe(TEST_CAPS.maxCalls);
    expect(opened?.aborted).toBe(true);
  });

  it("returns a hung session's case on the wall-time cap instead of waiting on it", async () => {
    const armed = deferred();
    let fire: (() => void) | undefined;
    const clock: CapClock = {
      after: (_ms, run) => {
        fire = run;
        armed.resolve();
        return () => {};
      },
    };
    let aborted = false;
    const open: SessionOpener = async () => ({
      session: {
        // Never settles: the case ends because the cap does, not because the model does.
        prompt: () => new Promise<void>(() => {}),
        waitForIdle: () => new Promise<void>(() => {}),
        abort: async () => {
          aborted = true;
        },
      },
      dispose: async () => {},
    });
    const candidate = modelCandidate(
      { name: "hung", model: "fake/model", shape: "unified", caps: TEST_CAPS },
      open,
      clock,
    );

    const running = candidate.run(CAP_CASE, "/nonexistent-workdir");
    await armed.promise;
    fire?.();
    const run = await running;
    expect(run.exhausted).toBe("time");
    expect(aborted).toBe(true);
  });

  it("carries an exhausted case into the score and the report", () => {
    const workdir = mkdtempSync(join(tmpdir(), "sypi-edit-exhausted-"));
    try {
      materialize(CAP_CASE, workdir);
      const run: CandidateRun = { calls: [], notes: [], durationMs: 1, exhausted: "calls" };
      const score = scoreCase(CAP_CASE, run, workdir);
      expect(score.exhausted).toBe("calls");
      expect(aggregate([score]).exhausted).toBe(1);

      const table = render(
        {
          results: [
            { candidate: "looping", describes: "", scores: [score], metrics: aggregate([score]) },
          ],
          skipped: [],
          live: true,
          caps: TEST_CAPS,
        },
        false,
      );
      expect(table).toContain("exhausted:");
      expect(table).toContain(`looping/${CAP_CASE.id}`);
      expect(table).toContain(`${TEST_CAPS.maxCalls}-call budget`);

      // The exhausted count is a column, so the row has to stay as wide as the header.
      const [header, , row] = table.split("\n");
      expect(row?.split("|")).toHaveLength(header?.split("|").length ?? 0);
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });
});

/** A corpus copy a rogue candidate may be caught writing into. */
function scratchCorpus(caseId: string): { root: string; editCase: ReturnType<typeof loadCase> } {
  const root = mkdtempSync(join(tmpdir(), "sypi-edit-corpus-copy-"));
  cpSync(join(CORPUS_DIR, caseId), join(root, caseId), { recursive: true });
  return { root, editCase: loadCase(join(root, caseId)) };
}

describe("edit bench corpus isolation", () => {
  it("reports every shape of change to a tree", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-edit-fingerprint-"));
    try {
      writeFileSync(join(root, "kept.txt"), "one\n");
      writeFileSync(join(root, "edited.txt"), "two\n");
      writeFileSync(join(root, "gone.txt"), "three\n");
      const before = fingerprintTree(root);

      writeFileSync(join(root, "edited.txt"), "two changed\n");
      rmSync(join(root, "gone.txt"));
      writeFileSync(join(root, "extra.txt"), "placeholder");

      expect(treeChanges(before, fingerprintTree(root))).toEqual([
        "added extra.txt",
        "changed edited.txt",
        "removed gone.txt",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("passes a tree nothing touched", () => {
    const { root } = scratchCorpus("single-line-timeout");
    try {
      const before = fingerprintTree(root);
      expect(() => assertCorpusUnchanged(before, "nobody", root)).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // The defect the first live run had: a model session left scratch files inside
  // the fixtures, and nothing noticed until the tree was read by hand.
  it("fails the run and names the culprit when a candidate writes into the corpus", async () => {
    const { root, editCase } = scratchCorpus("single-line-timeout");
    try {
      const before = fingerprintTree(root);
      const rogue: EditCandidate = {
        name: "rogue",
        describes: "writes outside the copy it was given",
        supports: async () => ({ ok: true }),
        run: async () => {
          writeFileSync(join(root, editCase.id, "input", "_scratch.txt"), "placeholder");
          return { calls: [], notes: [], durationMs: 0 };
        },
      };

      const failure = await runCase(rogue, editCase, { dir: root, before }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(CorpusMutatedError);
      expect((failure as CorpusMutatedError).changes).toEqual([
        `added ${editCase.id}/input/_scratch.txt`,
      ]);
      expect((failure as CorpusMutatedError).message).toContain("rogue/single-line-timeout");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lets a candidate that stays in its working directory through", async () => {
    const { root, editCase } = scratchCorpus("single-line-timeout");
    try {
      const before = fingerprintTree(root);
      const outcome = await runCase(recordedCandidate(), editCase, { dir: root, before });
      expect(outcome).not.toHaveProperty("skip");
      expect((outcome as { tier: string }).tier).toBe("exact");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves the committed corpus byte-identical after a full matrix run", async () => {
    const before = fingerprintTree(CORPUS_DIR);
    await runBench(argsFromEnv({}), corpus);
    expect(treeChanges(before, fingerprintTree(CORPUS_DIR))).toEqual([]);
  });
});
