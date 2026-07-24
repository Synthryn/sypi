import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Finding, GateDescriptor } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import { BRIEF_MAX, buildIncidentBrief } from "./brief.ts";
import {
  buildCitationNudge,
  checkCitations,
  extractCitations,
  type FileProbe,
} from "./citations.ts";
import { assertsSuccess, assistantText } from "./claims.ts";
import { type VerifyConfig, DEFAULT_CONFIG } from "./config.ts";
import { pickNewFindings, renderFinding } from "./diagnostics.ts";
import {
  type CommandRunner,
  type DiagnosticsProvider,
  type GateRootFinder,
  registerVerify,
  type VerifyDeps,
} from "./index.ts";
import { commandKind, VerifyLedger } from "./ledger.ts";
import { isNight, RateLimiter } from "./nag.ts";
import { buildReceipt } from "./receipt.ts";

// --- helpers ---------------------------------------------------------------

/** A config with the night window disabled, so timezone never flakes a test. */
function cfg(overrides: Partial<VerifyConfig> = {}): VerifyConfig {
  return { ...DEFAULT_CONFIG, night: false, ...overrides };
}

/** Load the extension with injected deps and a fixed clock. */
async function load(deps: VerifyDeps, options?: { cwd?: string }): Promise<Harness> {
  const h = options?.cwd !== undefined ? createHarness({ cwd: options.cwd }) : createHarness();
  await h.load((pi) => {
    registerVerify(pi, { now: () => 1000, ...deps });
  });
  return h;
}

function assistant(text: string): {
  role: "assistant";
  content: Array<{ type: "text"; text: string }>;
} {
  return { role: "assistant", content: [{ type: "text", text }] };
}

async function turnEnd(h: Harness, text: string): Promise<void> {
  await h.emit("turn_end", {
    type: "turn_end",
    turnIndex: 0,
    message: assistant(text),
    toolResults: [],
  });
}

async function bashResult(h: Harness, command: string, exitCode: number): Promise<void> {
  await h.emitToolResult({
    toolName: "bash",
    toolCallId: `bash-${command}`,
    input: { command },
    content: [{ type: "text", text: "ran" }],
    details: { exitCode },
    isError: exitCode !== 0,
  });
}

async function editResult(
  h: Harness,
  path: string,
): Promise<{ content: Array<{ type: string; text?: string }> }> {
  const result = await h.emitToolResult({
    toolName: "edit",
    toolCallId: `edit-${path}`,
    input: { path },
    content: [{ type: "text", text: "edited" }],
    details: undefined,
    isError: false,
  });
  return result;
}

async function readResult(h: Harness, path: string): Promise<void> {
  await h.emitToolResult({
    toolName: "read",
    toolCallId: `read-${path}`,
    input: { path },
    content: [{ type: "text", text: "file contents" }],
    details: undefined,
    isError: false,
  });
}

const FOUND_GATE: GateDescriptor = {
  found: true,
  source: "package.json",
  commands: [{ command: "npm", args: ["test"], label: "npm test" }],
  reason: "package.json test script",
};

const NO_GATE: GateDescriptor = { found: false, source: "none", commands: [], reason: "none" };

/** A diagnostics provider that always yields the same findings (or undefined). */
function fixedDiagnostics(findings: Finding[] | undefined): DiagnosticsProvider {
  return () => Promise.resolve(findings);
}

/** A diagnostics provider that returns each step's findings in turn (last one sticks). */
function scriptedDiagnostics(steps: Array<Finding[] | undefined>): DiagnosticsProvider {
  let i = 0;
  return () => Promise.resolve(steps[Math.min(i++, steps.length - 1)]);
}

/** A command runner that returns a fixed exit code and counts its calls. */
function spyRunner(exitCode: number, output = ""): { run: CommandRunner; calls: () => number } {
  let calls = 0;
  const run: CommandRunner = () => {
    calls += 1;
    return Promise.resolve({ exitCode, output });
  };
  return { run, calls: () => calls };
}

// --- green-lie tripwire --------------------------------------------

describe("green-lie tripwire", () => {
  it("blocks a claim of success when the last verification command exited nonzero", async () => {
    const h = await load({ readConfig: () => cfg(), discover: () => NO_GATE });
    await bashResult(h, "vitest run", 1); // last test failed, no edits since
    await turnEnd(h, "All tests pass. Done.");

    expect(h.sentMessages).toHaveLength(1);
    const message = h.sentMessages[0];
    expect(message?.customType).toBe("jardopi.verify.tripwire");
    expect((message?.options as { triggerTurn?: boolean } | undefined)?.triggerTurn).toBe(true);
    expect(String(message?.content)).toContain("vitest run");
  });

  it("stays silent when the last verification command passed", async () => {
    const h = await load({ readConfig: () => cfg({ receipt: false }), discover: () => NO_GATE });
    await bashResult(h, "vitest run", 0);
    await turnEnd(h, "All tests pass. Done.");
    expect(h.sentMessages).toHaveLength(0);
  });

  it("does not fire on a claim with no prior failing run", async () => {
    const h = await load({ readConfig: () => cfg({ receipt: false }), discover: () => NO_GATE });
    await turnEnd(h, "Looks done to me.");
    expect(h.sentMessages).toHaveLength(0);
  });
});

// --- verification receipt ------------------------------------------

describe("verification receipt", () => {
  it("lists the real commands and exit codes on a clean done-claim", async () => {
    const h = await load({ readConfig: () => cfg(), discover: () => NO_GATE });
    await bashResult(h, "npm run check", 0);
    await turnEnd(h, "Done — everything works.");

    expect(h.sentMessages).toHaveLength(1);
    const message = h.sentMessages[0];
    expect(message?.customType).toBe("jardopi.verify.receipt");
    const body = String(message?.content);
    expect(body).toContain("npm run check");
    expect(body).toContain("(exit 0)");
  });

  it("emits NO receipt on a done-claim with an empty ledger (nothing ran, nothing changed)", async () => {
    const h = await load({ readConfig: () => cfg(), discover: () => NO_GATE });
    await turnEnd(h, "Done.");
    expect(h.sentMessages).toHaveLength(0);
  });

  it("still emits a receipt on a done-claim with real changes and no gate", async () => {
    const h = await load({ readConfig: () => cfg(), discover: () => NO_GATE });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "Done.");

    expect(h.sentMessages).toHaveLength(1);
    const message = h.sentMessages[0];
    expect(message?.customType).toBe("jardopi.verify.receipt");
    expect(String(message?.content)).toContain("src/a.ts");
  });
});

// --- outcome-grounded done-gate ------------------------------------

describe("outcome-grounded done-gate", () => {
  it("does NOT re-run the gate on a done-claim with no unverified changes", async () => {
    const runner = spyRunner(1);
    const h = await load({
      readConfig: () => cfg(),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
    });
    await turnEnd(h, "Done.");
    expect(runner.calls()).toBe(0); // nothing pending → no re-run
  });

  it("re-runs the gate after unverified edits and blocks on failure", async () => {
    const runner = spyRunner(1, "src/a.ts(1,1): error TS2554: bad");
    const h = await load({
      readConfig: () => cfg(),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
      gitStat: () => Promise.resolve(""),
    });
    await editResult(h, "src/a.ts"); // unverified change
    await turnEnd(h, "Fixed it, tests pass.");

    expect(runner.calls()).toBe(1);
    expect(h.sentMessages).toHaveLength(1);
    const message = h.sentMessages[0];
    expect(message?.customType).toBe("jardopi.verify.donegate");
    expect((message?.options as { triggerTurn?: boolean } | undefined)?.triggerTurn).toBe(true);
  });

  it("clears the pending state and emits a receipt when the re-run passes", async () => {
    const runner = spyRunner(0);
    const h = await load({
      readConfig: () => cfg(),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "Done, all green.");

    expect(runner.calls()).toBe(1);
    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0]?.customType).toBe("jardopi.verify.receipt");
  });
});

// --- diagnostics-on-edit -------------------------------------------

describe("diagnostics-on-edit", () => {
  it("appends a new diagnostic, with the enclosing function, the same turn", async () => {
    const h = createHarness();
    const file = "broken.ts";
    writeFileSync(
      join(h.cwd, file),
      [
        "export function greet(name: string): string {",
        "  return `hi ${name}`;",
        "}",
        "",
        "export function run(): string {",
        '  return greet("a", "b");',
        "}",
        "",
      ].join("\n"),
    );
    const finding: Finding = {
      fingerprint: "fp-1",
      file,
      line: 6,
      column: 10,
      severity: "error",
      ruleId: "TS2554",
      message: "Expected 1 arguments, but got 2.",
    };
    await h.load((pi) => {
      registerVerify(pi, {
        now: () => 1000,
        readConfig: () => cfg({ diagnosticsOnEdit: true }),
        diagnostics: fixedDiagnostics([finding]),
      });
    });

    const result = await editResult(h, file);
    const appended = result.content.map((c) => c.text ?? "").join("\n");
    expect(appended).toContain("TS2554");
    expect(appended).toContain("Expected 1 arguments");
    expect(appended).toContain("run(): string"); // enclosing function shown
    expect(appended).toContain("> 6 |"); // offending line marked
  });

  it("appends nothing when the provider returns undefined (fail-closed, no LSP)", async () => {
    const h = createHarness();
    await h.load((pi) => {
      registerVerify(pi, {
        now: () => 1000,
        readConfig: () => cfg({ diagnosticsOnEdit: true }),
        diagnostics: fixedDiagnostics(undefined),
      });
    });
    const result = await editResult(h, "x.ts");
    expect(result.content).toHaveLength(1); // original content only
  });

  it("does NOT report a pre-existing error (seen at read time) on the first edit", async () => {
    const h = createHarness();
    const file = "seeded.ts";
    writeFileSync(
      join(h.cwd, file),
      ["export function a(): number {", "  return 1;", "}", ""].join("\n"),
    );
    const preexisting: Finding = {
      fingerprint: "pre-1",
      file,
      line: 2,
      severity: "error",
      ruleId: "TS2322",
      message: "pre-existing error",
    };
    await h.load((pi) => {
      registerVerify(pi, {
        now: () => 1000,
        readConfig: () => cfg({ diagnosticsOnEdit: true }),
        // Same finding present at read (baseline) and after the edit.
        diagnostics: scriptedDiagnostics([[preexisting], [preexisting]]),
      });
    });

    await readResult(h, file); // seeds the baseline from the pre-existing error
    const result = await editResult(h, file);
    expect(result.content).toHaveLength(1); // pre-existing error is not re-reported
  });

  it("reports an edit-introduced error even when a read baseline exists", async () => {
    const h = createHarness();
    const file = "seeded.ts";
    writeFileSync(
      join(h.cwd, file),
      [
        "export function a(): number {",
        "  return 1;",
        "}",
        "",
        "export function b(): number {",
        "  return bad;",
        "}",
        "",
      ].join("\n"),
    );
    const preexisting: Finding = {
      fingerprint: "pre-1",
      file,
      line: 2,
      severity: "error",
      ruleId: "TS2322",
      message: "pre-existing error",
    };
    const introduced: Finding = {
      fingerprint: "new-1",
      file,
      line: 6,
      column: 10,
      severity: "error",
      ruleId: "TS2304",
      message: "Cannot find name 'bad'.",
    };
    await h.load((pi) => {
      registerVerify(pi, {
        now: () => 1000,
        readConfig: () => cfg({ diagnosticsOnEdit: true }),
        // Baseline holds the pre-existing error; the edit adds a new one.
        diagnostics: scriptedDiagnostics([[preexisting], [preexisting, introduced]]),
      });
    });

    await readResult(h, file); // seeds the baseline (pre-1)
    const result = await editResult(h, file);
    const appended = result.content.map((c) => c.text ?? "").join("\n");
    expect(appended).toContain("(1 new)"); // exactly one new finding
    expect(appended).toContain("TS2304"); // the introduced error
    expect(appended).toContain("Cannot find name 'bad'");
    expect(appended).not.toContain("pre-existing error"); // baseline filtered it out
  });

  it("falls back to report-all when a file is edited with no prior read", async () => {
    const h = createHarness();
    const file = "unread.ts";
    writeFileSync(
      join(h.cwd, file),
      ["export function a(): number {", "  return bad;", "}", ""].join("\n"),
    );
    const finding: Finding = {
      fingerprint: "fp-1",
      file,
      line: 2,
      column: 10,
      severity: "error",
      ruleId: "TS2304",
      message: "Cannot find name 'bad'.",
    };
    await h.load((pi) => {
      registerVerify(pi, {
        now: () => 1000,
        readConfig: () => cfg({ diagnosticsOnEdit: true }),
        diagnostics: fixedDiagnostics([finding]),
      });
    });

    const result = await editResult(h, file); // no prior read → no baseline
    const appended = result.content.map((c) => c.text ?? "").join("\n");
    expect(appended).toContain("TS2304"); // all findings surface without a baseline
  });
});

// --- test-on-nonzero -----------------------------------------------

describe("test-on-nonzero", () => {
  it("injects nothing when the gate passes after a change", async () => {
    const runner = spyRunner(0);
    const h = await load({
      readConfig: () => cfg(),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "Made a change."); // no claim

    expect(runner.calls()).toBe(1);
    expect(h.sentMessages).toHaveLength(0);
  });

  it("injects the failure once when the gate fails after a change", async () => {
    const runner = spyRunner(1, "FAIL src/a.test.ts");
    const h = await load({
      readConfig: () => cfg(),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
      gitStat: () => Promise.resolve(""),
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "Made a change.");
    await turnEnd(h, "Another change."); // same window → rate-limited, no second run

    expect(runner.calls()).toBe(1);
    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0]?.customType).toBe("jardopi.verify.test");
  });

  it("never fires mid-work when testOnNonzeroMode is done-claim (gate runs only via the done-gate)", async () => {
    const runner = spyRunner(1, "FAIL src/a.test.ts");
    const h = await load({
      readConfig: () => cfg({ testOnNonzeroMode: "done-claim" }),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
      gitStat: () => Promise.resolve(""),
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "Made a change."); // dirty, no claim → mode suppresses the run
    expect(runner.calls()).toBe(0);
    expect(h.sentMessages).toHaveLength(0);

    await turnEnd(h, "Done, all green."); // the done-gate still fires on the claim
    expect(runner.calls()).toBe(1);
    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0]?.customType).toBe("jardopi.verify.donegate");
  });
});

// --- tooling-absent (exit 127) -------------------------------------

describe("tooling-absent (exit 127)", () => {
  it("reports a spawn-failed done-gate as tooling-absent, never a red gate", async () => {
    const runner = spyRunner(127, "spawn npm ENOENT");
    const h = await load({
      readConfig: () => cfg(),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "Done, all green.");

    const types = h.sentMessages.map((m) => m.customType);
    expect(types).not.toContain("jardopi.verify.donegate");
    expect(types).toContain("jardopi.verify.tooling");
    const note = h.sentMessages.find((m) => m.customType === "jardopi.verify.tooling");
    expect(String(note?.content)).toContain("npm test"); // names the missing tool
    expect(String(note?.content)).toContain("127");
    // Soft note; never a forced corrective turn.
    expect((note?.options as { triggerTurn?: boolean } | undefined)?.triggerTurn).toBeUndefined();
    // The claim still gets its receipt (real changes); tooling-absent is not a block.
    expect(types).toContain("jardopi.verify.receipt");
  });

  it("reports tooling-absent instead of a failed gate mid-work", async () => {
    const runner = spyRunner(127, "spawn npm ENOENT");
    const h = await load({
      readConfig: () => cfg(),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "Made a change."); // no claim → test-on-nonzero path

    expect(h.sentMessages).toHaveLength(1);
    const message = h.sentMessages[0];
    expect(message?.customType).toBe("jardopi.verify.tooling");
    expect(
      (message?.options as { triggerTurn?: boolean } | undefined)?.triggerTurn,
    ).toBeUndefined();
  });

  it("does not arm the green-lie tripwire from a spawn-failed run", async () => {
    const runner = spyRunner(127, "spawn npm ENOENT");
    const h = await load({
      readConfig: () => cfg(),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "Made a change."); // spawn-fail run: must not enter the ledger red
    await turnEnd(h, "Done."); // claim: done-gate re-runs (127 again), no tripwire

    expect(runner.calls()).toBe(2);
    const types = h.sentMessages.map((m) => m.customType);
    expect(types).not.toContain("jardopi.verify.tripwire");
    expect(types).not.toContain("jardopi.verify.donegate");
  });
});

// --- multi-repo rooting (T-380) ------------------------------------

/** A runner that records each call's cwd + label and fails when `fail(cwd)`. */
function multiRunner(
  fail: (cwd: string) => boolean,
  output = "",
): { run: CommandRunner; calls: Array<{ cwd: string; label: string }> } {
  const calls: Array<{ cwd: string; label: string }> = [];
  const run: CommandRunner = (command, args, cwd) => {
    calls.push({ cwd, label: `${command} ${args.join(" ")}` });
    return Promise.resolve({ exitCode: fail(cwd) ? 1 : 0, output });
  };
  return { run, calls };
}

/** Route a file's dir to `<ceiling>/repoA` or `<ceiling>/repoB`, else the ceiling. */
const twoRepoFinder: GateRootFinder = (fileDir, ceiling) => {
  if (fileDir.includes("repoA")) return join(ceiling, "repoA");
  if (fileDir.includes("repoB")) return join(ceiling, "repoB");
  return undefined;
};

describe("multi-repo rooting (T-380)", () => {
  it("runs each distinct sub-repo gate in its OWN dir and blocks on the failing repo", async () => {
    const runner = multiRunner((cwd) => cwd.endsWith("repoB"), "FAIL src/b.test.ts");
    const h = await load({
      readConfig: () => cfg(),
      findRoot: twoRepoFinder,
      discover: () => FOUND_GATE,
      runCommand: runner.run,
      gitStat: () => Promise.resolve(""),
    });
    await editResult(h, "repoA/src/a.ts");
    await editResult(h, "repoB/src/b.ts");
    await turnEnd(h, "Done, all green.");

    // Each root's gate ran in its own directory.
    expect(runner.calls).toHaveLength(2);
    expect(runner.calls.some((c) => c.cwd.endsWith("repoA"))).toBe(true);
    expect(runner.calls.some((c) => c.cwd.endsWith("repoB"))).toBe(true);
    // Blocked on repoB, and the brief names which repo failed.
    const msg = h.sentMessages[0];
    expect(msg?.customType).toBe("jardopi.verify.donegate");
    expect((msg?.options as { triggerTurn?: boolean } | undefined)?.triggerTurn).toBe(true);
    expect(String(msg?.content)).toContain("repoB");
  });

  it("lists per-repo commands in the receipt when both sub-repo gates pass", async () => {
    const runner = multiRunner(() => false);
    const h = await load({
      readConfig: () => cfg(),
      findRoot: twoRepoFinder,
      discover: () => FOUND_GATE,
      runCommand: runner.run,
    });
    await editResult(h, "repoA/src/a.ts");
    await editResult(h, "repoB/src/b.ts");
    await turnEnd(h, "Done, all green.");

    expect(runner.calls).toHaveLength(2);
    const receipt = h.sentMessages.find((m) => m.customType === "jardopi.verify.receipt");
    expect(receipt).toBeDefined();
    const body = String(receipt?.content);
    expect(body).toContain("repoA: npm test");
    expect(body).toContain("repoB: npm test");
  });

  it("runs each sub-repo gate mid-work (no claim) and injects the failing repo", async () => {
    const runner = multiRunner((cwd) => cwd.endsWith("repoB"), "FAIL src/b.test.ts");
    const h = await load({
      readConfig: () => cfg(),
      findRoot: twoRepoFinder,
      discover: () => FOUND_GATE,
      runCommand: runner.run,
      gitStat: () => Promise.resolve(""),
    });
    await editResult(h, "repoA/src/a.ts");
    await editResult(h, "repoB/src/b.ts");
    await turnEnd(h, "made some changes"); // no claim → test-on-nonzero path

    expect(runner.calls).toHaveLength(2);
    const msg = h.sentMessages.find((m) => m.customType === "jardopi.verify.test");
    expect(msg).toBeDefined();
    expect(String(msg?.content)).toContain("repoB");
  });

  it("falls back to a single cwd-rooted gate when no sub-repo marker is found", async () => {
    const runner = multiRunner(() => false);
    const h = await load({
      readConfig: () => cfg(),
      findRoot: () => undefined, // no marker anywhere → ceiling fallback
      discover: () => FOUND_GATE,
      runCommand: runner.run,
    });
    await editResult(h, "src/a.ts");
    await editResult(h, "lib/b.ts");
    await turnEnd(h, "Done, all green.");

    // Both files fall back to the one cwd root → the gate runs exactly once.
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]?.cwd).toBe(h.cwd);
    const receipt = h.sentMessages.find((m) => m.customType === "jardopi.verify.receipt");
    expect(String(receipt?.content)).toContain("ok npm test"); // unprefixed in single-repo
  });
});

// --- incident-brief-on-red -----------------------------------------

describe("incident brief on red", () => {
  it("attaches a compact brief naming the changed files on a red done-gate", async () => {
    const runner = spyRunner(1, "FAIL src/a.test.ts");
    const h = await load({
      readConfig: () => cfg(),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
      gitStat: () => Promise.resolve(" src/a.ts | 4 ++--\n 1 file changed, 2 insertions(+)"),
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "Fixed it, tests pass.");

    const body = String(h.sentMessages[0]?.content);
    expect(body).toContain("incident brief");
    expect(body).toContain("1 file changed"); // the --stat summary, not the raw diff
    expect(body).toContain("src/a.ts"); // pointer to the changed file
    expect(body.length).toBeLessThanOrEqual(BRIEF_MAX + 200); // + the short wrapper line
  });

  it("clamps the brief under budget even with a huge failure and changeset", async () => {
    const hugeStat = "src/x.ts | 999 ++++++\n".repeat(500);
    const runner = spyRunner(1, "boom\n".repeat(500));
    const h = await load({
      readConfig: () => cfg(),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
      gitStat: () => Promise.resolve(hugeStat),
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "Done.");

    const body = String(h.sentMessages[0]?.content);
    expect(body).toContain("incident brief");
    expect(body.length).toBeLessThanOrEqual(BRIEF_MAX + 200);
    expect(body).not.toContain(hugeStat); // the whole stat is never dumped wholesale
  });

  it("produces NO incident brief when the gate passes green", async () => {
    const runner = spyRunner(0);
    const h = await load({
      readConfig: () => cfg(),
      discover: () => FOUND_GATE,
      runCommand: runner.run,
      gitStat: () => Promise.resolve("should not appear"),
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "Done, all green.");

    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0]?.customType).toBe("jardopi.verify.receipt");
    expect(String(h.sentMessages[0]?.content)).not.toContain("incident brief");
  });

  it("summarizes with `git diff --stat` and never dumps the raw diff (real git)", async () => {
    const repo = mkdtempSync(join(tmpdir(), "jardopi-verify-git-"));
    const git = (...args: string[]): void => {
      execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
    };
    git("init", "-q");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    const file = "a.ts";
    writeFileSync(join(repo, file), "export const x = 1;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    // Diverge the committed file so `git diff --stat HEAD` reports real churn.
    writeFileSync(
      join(repo, file),
      "export const x = 1;\nexport const y = 2;\nexport const z = 3;\n",
    );

    const runner = spyRunner(1, "FAIL a.test.ts");
    const h = await load(
      { readConfig: () => cfg(), discover: () => FOUND_GATE, runCommand: runner.run },
      { cwd: repo },
    );
    await editResult(h, file);
    await turnEnd(h, "Fixed it, all green.");

    const body = String(h.sentMessages[0]?.content);
    expect(body).toContain("incident brief");
    expect(body).toContain("a.ts"); // named by --stat
    expect(body).toMatch(/file changed|insertion|\|/); // --stat churn shape
    expect(body).not.toContain("@@"); // raw diff hunk header never appears
    expect(body).not.toContain("export const y"); // raw added line never dumped
    expect(body.length).toBeLessThanOrEqual(BRIEF_MAX + 200);
  });
});

describe("buildIncidentBrief", () => {
  it("includes the failure tail and the git --stat summary", () => {
    const brief = buildIncidentBrief({
      exitCode: 1,
      failure: "FAIL src/a.test.ts\nexpected 1 got 2",
      filesSinceGreen: ["src/a.ts"],
      statSummary: " src/a.ts | 4 ++--\n 1 file changed, 2 insertions(+), 2 deletions(-)",
    });
    expect(brief).toContain("gate red (exit 1)");
    expect(brief).toContain("expected 1 got 2");
    expect(brief).toContain("git diff --stat");
    expect(brief).toContain("1 file changed");
  });

  it("falls back to bare file pointers when no git stat is available", () => {
    const brief = buildIncidentBrief({
      exitCode: 2,
      failure: "boom",
      filesSinceGreen: ["src/a.ts", "src/b.ts"],
      statSummary: "",
    });
    expect(brief).toContain("changed since last green (2 file(s))");
    expect(brief).toContain("src/a.ts");
    expect(brief).toContain("src/b.ts");
  });

  it("stays under the budget for a huge failure and changeset", () => {
    const brief = buildIncidentBrief({
      exitCode: 1,
      failure: "x".repeat(10_000),
      filesSinceGreen: Array.from({ length: 200 }, (_, i) => `src/f${i}.ts`),
      statSummary: "y".repeat(10_000),
    });
    expect(brief.length).toBeLessThanOrEqual(BRIEF_MAX);
  });

  it("keeps the tail of the failure, where the error lands", () => {
    const brief = buildIncidentBrief({
      exitCode: 1,
      failure: `${"noise\n".repeat(400)}ERROR: the real cause`,
      filesSinceGreen: [],
      statSummary: "",
    });
    expect(brief).toContain("ERROR: the real cause");
  });
});

// --- citation-validity ---------------------------------------------

/** A probe reporting each named suffix as a real file with N lines; all else absent. */
function probeFor(files: Record<string, number>): FileProbe {
  return (abs) => {
    for (const [name, lineCount] of Object.entries(files)) {
      if (abs.endsWith(name)) return { exists: true, lineCount };
    }
    return { exists: false, lineCount: 0 };
  };
}

/** Unit-test probe: `a.ts` exists with 10 lines, everything else absent. */
const probeAOnly: FileProbe = (abs) =>
  abs.endsWith("a.ts") ? { exists: true, lineCount: 10 } : { exists: false, lineCount: 0 };

/** Unit-test probe that must never be called (asserts out-of-project paths are skipped). */
const probeNever: FileProbe = () => {
  throw new Error("out-of-project path must not be probed");
};

describe("citation-validity", () => {
  it("flags a citation whose line is past EOF after an edit", async () => {
    const h = await load({
      readConfig: () => cfg({ testOnNonzero: false, receipt: false }),
      discover: () => NO_GATE,
      probeFile: probeFor({ "src/a.ts": 10 }),
    });
    await editResult(h, "src/a.ts"); // an edit landed → tree is dirty
    await turnEnd(h, "Updated the handler at src/a.ts:99.");

    expect(h.sentMessages).toHaveLength(1);
    const message = h.sentMessages[0];
    expect(message?.customType).toBe("jardopi.verify.citation");
    expect(String(message?.content)).toContain("src/a.ts:99");
    expect(String(message?.content)).toContain("out of range");
    // Soft nudge: display-only, never a forced turn.
    expect(
      (message?.options as { triggerTurn?: boolean } | undefined)?.triggerTurn,
    ).toBeUndefined();
  });

  it("flags a citation to a file that no longer exists", async () => {
    const h = await load({
      readConfig: () => cfg({ testOnNonzero: false, receipt: false }),
      discover: () => NO_GATE,
      probeFile: probeFor({}),
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "The old code was in gone.ts:5.");

    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0]?.customType).toBe("jardopi.verify.citation");
    expect(String(h.sentMessages[0]?.content)).toContain("file not found");
  });

  it("stays silent when the cited line is in range", async () => {
    const h = await load({
      readConfig: () => cfg({ testOnNonzero: false, receipt: false }),
      discover: () => NO_GATE,
      probeFile: probeFor({ "src/a.ts": 100 }),
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "The fix is at src/a.ts:42.");
    expect(h.sentMessages).toHaveLength(0);
  });

  it("does not scan citations before any edit lands (after-edits only)", async () => {
    const h = await load({
      readConfig: () => cfg({ testOnNonzero: false, receipt: false }),
      discover: () => NO_GATE,
      probeFile: probeFor({}),
    });
    await turnEnd(h, "The bug lives at ghost.ts:9."); // no edit → not dirty
    expect(h.sentMessages).toHaveLength(0);
  });

  it("nags at most once per rate-limit window", async () => {
    const h = await load({
      readConfig: () => cfg({ testOnNonzero: false, receipt: false }),
      discover: () => NO_GATE,
      probeFile: probeFor({ "src/a.ts": 3 }),
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "look at src/a.ts:50");
    await turnEnd(h, "still src/a.ts:50"); // same window → suppressed
    expect(h.sentMessages).toHaveLength(1);
  });

  it("is suppressed during the night window", async () => {
    const nightTime = new Date(2026, 0, 1, 3, 0).getTime(); // local 03:00
    const h = await load({
      now: () => nightTime,
      readConfig: () => ({
        ...DEFAULT_CONFIG,
        night: { start: 2, end: 5 },
        testOnNonzero: false,
        receipt: false,
      }),
      discover: () => NO_GATE,
      probeFile: probeFor({ "src/a.ts": 2 }),
    });
    await editResult(h, "src/a.ts");
    await turnEnd(h, "src/a.ts:80 is where it was");
    expect(h.sentMessages).toHaveLength(0);
  });

  it("checks a real file on disk with the default probe", async () => {
    const h = createHarness();
    writeFileSync(join(h.cwd, "small.ts"), ["const x = 1;", "const y = 2;", ""].join("\n"));
    await h.load((pi) => {
      registerVerify(pi, {
        now: () => 1000,
        readConfig: () => cfg({ testOnNonzero: false, receipt: false }),
        discover: () => NO_GATE,
      });
    });
    await editResult(h, "small.ts");
    await turnEnd(h, "see small.ts:900 for details");

    expect(h.sentMessages).toHaveLength(1);
    expect(String(h.sentMessages[0]?.content)).toContain("small.ts:900");
  });
});

describe("extractCitations", () => {
  it("pulls project-relative file:line refs and dedupes, dropping the column", () => {
    const cites = extractCitations("fixed src/a.ts:42 again src/a.ts:42, plus lib/b.tsx:10:5");
    expect(cites).toEqual([
      { path: "src/a.ts", line: 42 },
      { path: "lib/b.tsx", line: 10 },
    ]);
  });
  it("ignores URLs, clock times, and version numbers", () => {
    expect(extractCitations("see http://site.com:8080 at 9:45 for v1.2:3")).toHaveLength(0);
  });
});

describe("checkCitations", () => {
  it("flags a missing file and an out-of-range line, and passes a valid one", () => {
    const problems = checkCitations(
      [
        { path: "a.ts", line: 5 }, // valid
        { path: "a.ts", line: 99 }, // out of range
        { path: "gone.ts", line: 1 }, // missing
      ],
      "/repo",
      probeAOnly,
    );
    expect(problems.map((p) => p.kind)).toEqual(["out-of-range", "missing"]);
  });
  it("skips citations resolving outside the project (never probed)", () => {
    expect(checkCitations([{ path: "/etc/hosts.txt", line: 1 }], "/repo", probeNever)).toHaveLength(
      0,
    );
  });
});

describe("buildCitationNudge", () => {
  it("renders both staleness kinds", () => {
    const out = buildCitationNudge([
      { citation: { path: "a.ts", line: 99 }, kind: "out-of-range", lineCount: 10 },
      { citation: { path: "gone.ts", line: 1 }, kind: "missing" },
    ]);
    expect(out).toContain("a.ts:99 — file has only 10 line(s)");
    expect(out).toContain("gone.ts:1 — file not found");
  });
});

// --- unit: claims ----------------------------------------------------------

describe("assertsSuccess", () => {
  it("recognizes positive claims", () => {
    for (const t of [
      "all tests pass",
      "done",
      "the build succeeds",
      "\u2705 complete",
      "no errors",
    ]) {
      expect(assertsSuccess(t)).toBe(true);
    }
  });
  it("vetoes on failure admissions", () => {
    for (const t of ["tests still fail", "not done yet", "\u274c broken", "does not pass", ""]) {
      expect(assertsSuccess(t)).toBe(false);
    }
  });
  it("extracts assistant text parts only", () => {
    expect(assistantText({ role: "assistant", content: [{ type: "text", text: "hi" }] })).toBe(
      "hi",
    );
    expect(assistantText({ role: "user", content: [{ type: "text", text: "hi" }] })).toBe("");
  });
});

// --- unit: ledger ----------------------------------------------------------

describe("commandKind", () => {
  it("classifies verification commands", () => {
    expect(commandKind("npm test")).toBe("test");
    expect(commandKind("npm run check")).toBe("check");
    expect(commandKind("tsc --noEmit")).toBe("typecheck");
    expect(commandKind("oxlint --deny-warnings")).toBe("lint");
    expect(commandKind("npm run build")).toBe("build");
    expect(commandKind("go test ./...")).toBe("test");
    expect(commandKind("ls -la")).toBeUndefined();
  });
});

describe("VerifyLedger", () => {
  it("tracks last-gate outcome, dirtiness, and the receipt snapshot", () => {
    const ledger = new VerifyLedger();
    ledger.recordCommand("vitest run", 1);
    expect(ledger.lastGateFailed()).toBe(true);
    expect(ledger.isDirty()).toBe(false);

    ledger.recordChange(["src/a.ts"]);
    expect(ledger.isDirty()).toBe(true);

    ledger.recordGateRun("npm run check", 0);
    expect(ledger.isDirty()).toBe(false);
    expect(ledger.lastGateFailed()).toBe(false);

    const snap = ledger.snapshot();
    expect(snap.filesChanged).toEqual(["src/a.ts"]);
    expect(snap.commands.map((c) => c.label)).toContain("npm run check");
  });

  it("ignores non-verification commands", () => {
    const ledger = new VerifyLedger();
    ledger.recordCommand("ls -la", 0);
    expect(ledger.snapshot().commands).toHaveLength(0);
    expect(ledger.lastGateFailed()).toBe(false);
  });

  it("tracks files changed since the last green and resets them on green", () => {
    const ledger = new VerifyLedger();
    ledger.recordChange(["src/a.ts"]);
    ledger.recordChange(["src/b.ts"]);
    expect(ledger.filesSinceGreen()).toEqual(["src/a.ts", "src/b.ts"]);

    ledger.recordGateRun("npm test", 1); // red → the delta persists
    expect(ledger.filesSinceGreen()).toEqual(["src/a.ts", "src/b.ts"]);

    ledger.recordGateRun("npm test", 0); // green → the delta clears
    expect(ledger.filesSinceGreen()).toEqual([]);

    ledger.recordChange(["src/c.ts"]); // edits after green start a fresh delta
    expect(ledger.filesSinceGreen()).toEqual(["src/c.ts"]);
  });
});

// --- unit: diagnostics rendering ------------------------------------------

describe("renderFinding", () => {
  const source = ["function outer() {", "  const x = 1;", "  return x + y;", "}"].join("\n");
  const finding: Finding = {
    fingerprint: "fp",
    file: "a.ts",
    line: 3,
    column: 14,
    severity: "error",
    ruleId: "TS2304",
    message: "Cannot find name 'y'.",
  };
  it("shows the enclosing function and marks the offending line", () => {
    const out = renderFinding(source, finding);
    expect(out).toContain("function outer()");
    expect(out).toContain("> 3 |");
    expect(out).toContain("^");
    expect(out).toContain("TS2304");
  });
  it("degrades to a header when the line is unavailable", () => {
    const noLine: Finding = {
      fingerprint: "fp",
      file: "a.ts",
      severity: "error",
      message: "Cannot find name 'y'.",
    };
    const out = renderFinding("", noLine);
    expect(out).toContain("Cannot find name");
    expect(out).not.toContain("|");
  });
});

describe("pickNewFindings", () => {
  it("returns only findings unseen since the last run and updates the known set", () => {
    const known = new Set<string>();
    const a: Finding = { fingerprint: "a", severity: "error", message: "m" };
    const b: Finding = { fingerprint: "b", severity: "error", message: "n" };
    expect(pickNewFindings([a, b], known).map((f) => f.fingerprint)).toEqual(["a", "b"]);
    expect(pickNewFindings([a, b], known)).toHaveLength(0); // both known now
    expect(pickNewFindings([b], known).map((f) => f.fingerprint)).toEqual([]); // b still known
  });
});

// --- unit: receipt ---------------------------------------------------------

describe("buildReceipt", () => {
  it("marks pass/fail with exit codes", () => {
    const out = buildReceipt({
      commands: [
        { label: "npm run check", exitCode: 0, kind: "check" },
        { label: "npm test", exitCode: 1, kind: "test" },
      ],
      filesChanged: ["src/a.ts"],
    });
    expect(out).toContain("ok npm run check  (exit 0)");
    expect(out).toContain("FAIL npm test  (exit 1)");
    expect(out).toContain("files changed (1)");
  });
  it("is explicit about an empty ledger", () => {
    expect(buildReceipt({ commands: [], filesChanged: [] })).toContain(
      "no verification commands ran",
    );
  });
});

// --- unit: nag -------------------------------------------------------------

describe("isNight", () => {
  it("handles a window that wraps midnight", () => {
    const w = { start: 22, end: 7 };
    expect(isNight(new Date(2026, 6, 19, 23, 0), w)).toBe(true);
    expect(isNight(new Date(2026, 6, 19, 3, 0), w)).toBe(true);
    expect(isNight(new Date(2026, 6, 19, 12, 0), w)).toBe(false);
  });
  it("is never night when disabled", () => {
    expect(isNight(new Date(2026, 6, 19, 3, 0), false)).toBe(false);
  });
});

describe("RateLimiter", () => {
  it("allows a key once per window", () => {
    const rl = new RateLimiter(1000);
    expect(rl.allow("k", 0)).toBe(true);
    expect(rl.allow("k", 500)).toBe(false);
    expect(rl.allow("k", 1500)).toBe(true);
    expect(rl.allow("other", 500)).toBe(true);
  });
});
