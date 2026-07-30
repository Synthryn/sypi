import { describe, expect, it } from "vitest";
import { sessionCost } from "../../core/session-usage.ts";
import { writeProfile } from "../../core/profile.ts";
import { createHarness } from "../../test/harness.ts";
import { DEFAULT_LOOPGUARD_CONFIG, readLoopguardConfig, resetLoopguardWarnings } from "./config.ts";
import extension, {
  budgetBlockReason,
  createLoopDetector,
  createSpendMeter,
  hashString,
  loopBlockReason,
  readBudgetCap,
  toolCallSignature,
} from "./index.ts";

const LOOP_WINDOW = DEFAULT_LOOPGUARD_CONFIG.window;
const LOOP_REPEAT_LIMIT = DEFAULT_LOOPGUARD_CONFIG.repeatLimit;

/** Push a message-shaped assistant entry with a billed cost onto a harness. */
function seedCost(entries: unknown[], total: number, provider = "deepseek"): void {
  entries.push({
    type: "message",
    message: { role: "assistant", provider, model: "test", usage: { cost: { total } } },
  });
}

describe("sypi-loopguard hashing", () => {
  it("hashes deterministically and distinguishes inputs", () => {
    expect(hashString("abc")).toBe(hashString("abc"));
    expect(hashString("abc")).not.toBe(hashString("abd"));
    expect(hashString("")).toMatch(/^[0-9a-f]{8}$/);
  });

  it("collapses whitespace/case near-duplicates but keeps real differences", () => {
    const a = toolCallSignature("bash", { command: "git status" });
    const b = toolCallSignature("bash", { command: "GIT   status  " });
    expect(a).toBe(b);

    const different = toolCallSignature("bash", { command: "git log" });
    expect(different).not.toBe(a);

    // key order does not matter
    expect(toolCallSignature("edit", { path: "a", text: "x" })).toBe(
      toolCallSignature("edit", { text: "x", path: "a" }),
    );

    // same input, different tool → different signature
    expect(toolCallSignature("read", { path: "a" })).not.toBe(
      toolCallSignature("write", { path: "a" }),
    );
  });
});

describe("sypi-loopguard detector", () => {
  it("passes the first repeats then blocks at the limit", () => {
    const detector = createLoopDetector(LOOP_WINDOW, LOOP_REPEAT_LIMIT);
    const sig = "x";
    // First LOOP_REPEAT_LIMIT-1 occurrences pass; the limit-th and beyond block.
    for (let i = 0; i < LOOP_REPEAT_LIMIT - 1; i++) expect(detector.check(sig)).toBe(false);
    expect(detector.check(sig)).toBe(true);
    expect(detector.check(sig)).toBe(true);
  });

  it("never blocks a stream of distinct signatures", () => {
    const detector = createLoopDetector(LOOP_WINDOW, LOOP_REPEAT_LIMIT);
    for (let i = 0; i < LOOP_WINDOW * 2; i++) {
      expect(detector.check(`sig-${i}`)).toBe(false);
    }
  });

  it("ages a repeat out of the window so it no longer counts", () => {
    const detector = createLoopDetector(3, 3);
    detector.check("a"); // window: a
    detector.check("b"); // window: a,b
    detector.check("c"); // window: a,b,c
    // "a" is about to be evicted; two fresh distinct calls flush the window.
    expect(detector.check("d")).toBe(false); // evicts a → b,c,d
    expect(detector.check("e")).toBe(false); // evicts b → c,d,e
    // A now looks brand new again.
    expect(detector.check("a")).toBe(false);
  });
});

describe("sypi-loopguard budget cap parsing", () => {
  it("reads a positive numeric cap and rejects everything else", () => {
    expect(readBudgetCap({ name: "p", loopguard: { budgetUsd: 2.5 } } as never)).toBe(2.5);
    expect(readBudgetCap({ name: "p", loopguard: { budgetUsd: 0 } } as never)).toBeUndefined();
    expect(readBudgetCap({ name: "p", loopguard: { budgetUsd: -1 } } as never)).toBeUndefined();
    expect(readBudgetCap({ name: "p", loopguard: { budgetUsd: "5" } } as never)).toBeUndefined();
    expect(readBudgetCap({ name: "p", loopguard: {} } as never)).toBeUndefined();
    expect(readBudgetCap({ name: "p" })).toBeUndefined();
    expect(readBudgetCap(undefined)).toBeUndefined();
  });
});

/** isOAuth predicate that bills every turn (nothing is subscription/OAuth-zeroed). */
function countAll(): boolean {
  return false;
}

describe("sypi-loopguard spend meter (incremental budget accounting)", () => {
  it("matches a full re-scan as entries are appended, without under-counting", () => {
    const meter = createSpendMeter();
    const entries: unknown[] = [];
    let running = 0;
    for (const c of [0.1, 0.25, 0, 0.4, 0.05, 0.2]) {
      seedCost(entries, c);
      running += c;
      // The memoized fold must equal both the running truth and a full re-scan.
      const incremental = meter.spend(entries, countAll);
      expect(incremental).toBeCloseTo(running, 10);
      expect(incremental).toBeCloseTo(sessionCost(entries, countAll) ?? 0, 10);
    }
  });

  it("folds only new entries yet stays correct and idempotent across appends", () => {
    const meter = createSpendMeter();
    const entries: unknown[] = [];
    entries.push({ type: "custom", data: {} }); // non-message noise contributes nothing
    expect(meter.spend(entries, countAll)).toBe(0);
    seedCost(entries, 0.7);
    expect(meter.spend(entries, countAll)).toBeCloseTo(0.7, 10);
    // No new entries → cached total, no re-scan, same answer.
    expect(meter.spend(entries, countAll)).toBeCloseTo(0.7, 10);
    seedCost(entries, 0.3);
    expect(meter.spend(entries, countAll)).toBeCloseTo(1.0, 10);
  });

  it("recomputes from scratch if the entry list ever shrinks (stale-cursor guard)", () => {
    const meter = createSpendMeter();
    const entries: unknown[] = [];
    seedCost(entries, 0.5);
    seedCost(entries, 0.5);
    expect(meter.spend(entries, countAll)).toBeCloseTo(1.0, 10);
    // A truncated/replaced log shorter than the cursor must not carry the stale
    // $1.00 forward — the meter recomputes over what is actually present.
    const shrunk: unknown[] = [];
    seedCost(shrunk, 0.2);
    expect(meter.spend(shrunk, countAll)).toBeCloseTo(0.2, 10);
  });

  it("trips the cap at the right spend through the memoized path", () => {
    // Drive spend across a $1 cap one appended turn at a time; the memoized meter
    // must report the exact cumulative spend and trip only when it truly crosses.
    const meter = createSpendMeter();
    const entries: unknown[] = [];
    const cap = 1;
    const crossings: boolean[] = [];
    for (const c of [0.4, 0.4, 0.4]) {
      seedCost(entries, c);
      crossings.push(meter.spend(entries, countAll) >= cap);
    }
    // 0.4 and 0.8 stay under; 1.2 crosses — the cap trips on the third turn only.
    expect(crossings).toEqual([false, false, true]);
    expect(meter.spend(entries, countAll)).toBeCloseTo(1.2, 10);
  });
});

describe("sypi-loopguard reasons", () => {
  it("names the tool in the loop reason and cites the transcript", () => {
    const reason = loopBlockReason("bash");
    expect(reason).toContain("`bash`");
    expect(reason).toContain("transcript");
  });

  it("reports spend and cap in the budget reason", () => {
    expect(budgetBlockReason(2, 1)).toContain("$2.00");
    expect(budgetBlockReason(2, 1)).toContain("$1.00");
  });
});

describe("sypi-loopguard tool_call wiring", () => {
  it("blocks a near-duplicate cycle with a reason and lets the first tries through", async () => {
    const h = createHarness();
    await h.load(extension);
    const call = { toolName: "bash", toolCallId: "t", input: { command: "npm test" } };

    expect(await h.emitToolCall(call)).toBeUndefined();
    expect(await h.emitToolCall(call)).toBeUndefined();
    const blocked = await h.emitToolCall(call);
    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain("Loop guard");
    expect(blocked?.reason).toContain("`bash`");
  });

  it("exempts read-family tools so a re-read after an edit is never a loop", async () => {
    const h = createHarness();
    await h.load(extension);
    // The identical read/grep repeated well past the limit stays allowed (the
    // file may have changed between reads — the edit→verify loop must not block).
    for (let i = 0; i < LOOP_REPEAT_LIMIT + 2; i += 1) {
      expect(
        await h.emitToolCall({ toolName: "read", toolCallId: `r${i}`, input: { path: "x.ts" } }),
      ).toBeUndefined();
      expect(
        await h.emitToolCall({ toolName: "grep", toolCallId: `g${i}`, input: { pattern: "foo" } }),
      ).toBeUndefined();
    }
    // A repeated non-read still trips the loop block at the limit (signature
    // ignores toolCallId, so identical input counts as the same call).
    const spin = { toolName: "bash", input: { command: "npm test" } };
    for (let i = 0; i < LOOP_REPEAT_LIMIT - 1; i += 1) {
      expect(await h.emitToolCall({ ...spin, toolCallId: `s${i}` })).toBeUndefined();
    }
    expect((await h.emitToolCall({ ...spin, toolCallId: "s-last" }))?.block).toBe(true);
  });

  it("lets distinct calls pass", async () => {
    const h = createHarness();
    await h.load(extension);
    expect(
      await h.emitToolCall({ toolName: "bash", toolCallId: "a", input: { command: "ls" } }),
    ).toBeUndefined();
    expect(
      await h.emitToolCall({ toolName: "bash", toolCallId: "b", input: { command: "pwd" } }),
    ).toBeUndefined();
    expect(
      await h.emitToolCall({ toolName: "read", toolCallId: "c", input: { path: "x.ts" } }),
    ).toBeUndefined();
  });

  it("honors loopguard.window and loopguard.repeatLimit from the profile", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", loopguard: { repeatLimit: 2 } });
    await h.load(extension);
    const call = { toolName: "bash", toolCallId: "t", input: { command: "npm test" } };
    // Limit 2: the first pass is free, the second identical call blocks.
    expect(await h.emitToolCall(call)).toBeUndefined();
    const blocked = await h.emitToolCall(call);
    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain("1+ times");
  });

  it("falls back to the default detector shape on an invalid value", () => {
    createHarness();
    writeProfile({ name: "personal", loopguard: { window: 0, repeatLimit: 1.5 } });
    expect(readLoopguardConfig()).toEqual(DEFAULT_LOOPGUARD_CONFIG);
  });

  it("clamps a repeat limit the window can never reach, and says so", () => {
    createHarness();
    resetLoopguardWarnings();
    // Individually valid, jointly broken: the ring holds 4 signatures, so a
    // limit of 20 would leave the guard permanently unreachable.
    writeProfile({ name: "personal", loopguard: { window: 4, repeatLimit: 20 } });
    const warnings: string[] = [];
    const config = readLoopguardConfig(undefined, (message) => warnings.push(message));
    expect(config).toEqual({ window: 4, repeatLimit: 5 });
    expect(warnings[0]).toContain("could never fire - clamped to 5");
    // One notice per session, not one per tool call.
    expect(readLoopguardConfig(undefined, (message) => warnings.push(message)).repeatLimit).toBe(5);
    expect(warnings.length).toBe(1);
    resetLoopguardWarnings();
  });

  it("a clamped guard still blocks: the limit stays reachable inside the window", async () => {
    const h = createHarness();
    resetLoopguardWarnings();
    writeProfile({ name: "personal", loopguard: { window: 2, repeatLimit: 99 } });
    await h.load(extension);
    const call = { toolName: "bash", toolCallId: "t", input: { command: "npm test" } };
    // Clamped to window + 1 = 3, so the third identical call trips it.
    expect(await h.emitToolCall(call)).toBeUndefined();
    expect(await h.emitToolCall(call)).toBeUndefined();
    expect((await h.emitToolCall(call))?.block).toBe(true);
    resetLoopguardWarnings();
  });

  it("trips the budget breaker at the cap and passes under it", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", loopguard: { budgetUsd: 1 } } as never);
    await h.load(extension);

    // Under cap: distinct call passes.
    seedCost(h.entries as unknown as unknown[], 0.5);
    expect(
      await h.emitToolCall({ toolName: "bash", toolCallId: "u", input: { command: "ls" } }),
    ).toBeUndefined();

    // Push spend to/over the cap: the next call is blocked regardless of novelty.
    seedCost(h.entries as unknown as unknown[], 0.6); // total 1.1 >= 1
    const blocked = await h.emitToolCall({
      toolName: "bash",
      toolCallId: "o",
      input: { command: "date" },
    });
    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain("Budget guard");
  });

  it("ignores subscription (OAuth-zeroed) spend is left to core; no cap set → never blocks on budget", async () => {
    const h = createHarness();
    writeProfile({ name: "personal" });
    await h.load(extension);
    seedCost(h.entries as unknown as unknown[], 999);
    // No cap configured → budget breaker is off; a novel call passes.
    expect(
      await h.emitToolCall({ toolName: "bash", toolCallId: "n", input: { command: "ls" } }),
    ).toBeUndefined();
  });
});
