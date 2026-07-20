import { describe, expect, it } from "vitest";
import { createHarness, type Harness, type ToolResultLike } from "../../test/harness.ts";
import {
  type AskClassifier,
  type AskDecision,
  buildPrompt,
  candidateOp,
  parseDecision,
} from "./classify.ts";
import { type DriftConfig, DEFAULT_CONFIG } from "./config.ts";
import { classifyTool, DetourCounter, detourNudge } from "./detour.ts";
import { type DriftDeps, registerDrift } from "./index.ts";
import { isNight, RateLimiter } from "./nag.ts";

// --- helpers ---------------------------------------------------------------

/** Fixed daytime clock (noon) so the default night window never flakes a test. */
const NOON = new Date(2026, 6, 19, 12, 0).getTime();
/** Fixed clock at 3am — inside the default 22→7 night window. */
const NIGHT = new Date(2026, 6, 19, 3, 0).getTime();

/** A config with the night window disabled, so timezone never flakes a test. */
function cfg(overrides: Partial<DriftConfig> = {}): DriftConfig {
  return { ...DEFAULT_CONFIG, night: false, ...overrides };
}

/** Load the extension with injected deps and a fixed daytime clock. */
async function load(deps: DriftDeps): Promise<Harness> {
  const h = createHarness();
  await h.load((pi) => {
    registerDrift(pi, { now: () => NOON, ...deps });
  });
  return h;
}

/** A classifier stub returning a scripted decision and counting its calls. */
function fakeClassifier(decision: AskDecision | undefined): {
  classify: AskClassifier;
  calls: () => number;
} {
  let calls = 0;
  const classify: AskClassifier = () => {
    calls += 1;
    return Promise.resolve(decision);
  };
  return { classify, calls: () => calls };
}

async function toolCall(
  h: Harness,
  toolName: string,
  input: Record<string, unknown>,
): Promise<{ block: true; reason?: string } | undefined> {
  return h.emitToolCall({ toolName, toolCallId: `${toolName}-call`, input });
}

async function readResult(h: Harness, id: number): Promise<ToolResultLike> {
  return h.emitToolResult({
    toolName: "read",
    toolCallId: `read-${id}`,
    input: { path: `f${id}.ts` },
    content: [{ type: "text", text: "data" }],
    isError: false,
  });
}

async function editResult(h: Harness, isError = false): Promise<ToolResultLike> {
  return h.emitToolResult({
    toolName: "edit",
    toolCallId: `edit-${isError ? "fail" : "ok"}`,
    input: { path: "src/a.ts" },
    content: [{ type: "text", text: "edited" }],
    isError,
  });
}

/** Count the text blocks in a tool result (a nudge appends one). */
function textBlocks(result: ToolResultLike): number {
  return result.content.length;
}

// --- classifier: fires on low-confidence edit, not on routine reads --------

describe("ask-vs-assume classifier (T-227)", () => {
  it("blocks a low-confidence edit and surfaces the clarifying question", async () => {
    const fake = fakeClassifier({
      needQuestion: true,
      question: "Which config file — dev or prod?",
    });
    const h = await load({ readConfig: () => cfg({ classifier: true }), classify: fake.classify });

    const block = await toolCall(h, "edit", { path: "src/a.ts" });

    expect(fake.calls()).toBe(1);
    expect(block?.block).toBe(true);
    expect(block?.reason).toContain("Which config file");
    expect(block?.reason).toContain("ask-before-assume");
  });

  it("never even runs the classifier on a routine read", async () => {
    const fake = fakeClassifier({ needQuestion: true, question: "?" });
    const h = await load({ readConfig: () => cfg({ classifier: true }), classify: fake.classify });

    const block = await toolCall(h, "read", { path: "src/a.ts" });

    expect(fake.calls()).toBe(0); // a read is never a candidate → no spawn
    expect(block).toBeUndefined();
  });

  it("is OFF by default — no spawn, no block, until opted in", async () => {
    const fake = fakeClassifier({ needQuestion: true, question: "?" });
    const h = await load({ readConfig: () => cfg(), classify: fake.classify });

    const block = await toolCall(h, "edit", { path: "src/a.ts" });

    expect(fake.calls()).toBe(0);
    expect(block).toBeUndefined();
  });

  it("lets the edit proceed when the classifier says no question is needed", async () => {
    const fake = fakeClassifier({ needQuestion: false, question: "" });
    const h = await load({ readConfig: () => cfg({ classifier: true }), classify: fake.classify });

    const block = await toolCall(h, "edit", { path: "src/a.ts" });

    expect(fake.calls()).toBe(1);
    expect(block).toBeUndefined();
  });

  it("fails open — a classifier failure (undefined) never blocks the op", async () => {
    const fake = fakeClassifier(undefined);
    const h = await load({ readConfig: () => cfg({ classifier: true }), classify: fake.classify });

    const block = await toolCall(h, "edit", { path: "src/a.ts" });

    expect(fake.calls()).toBe(1);
    expect(block).toBeUndefined();
  });

  it("also gates a destructive bash command", async () => {
    const fake = fakeClassifier({ needQuestion: true, question: "Delete the whole build dir?" });
    const h = await load({ readConfig: () => cfg({ classifier: true }), classify: fake.classify });

    const block = await toolCall(h, "bash", { command: "rm -rf build" });

    expect(fake.calls()).toBe(1);
    expect(block?.block).toBe(true);
  });

  it("ignores a harmless bash command", async () => {
    const fake = fakeClassifier({ needQuestion: true, question: "?" });
    const h = await load({ readConfig: () => cfg({ classifier: true }), classify: fake.classify });

    const block = await toolCall(h, "bash", { command: "ls -la" });

    expect(fake.calls()).toBe(0);
    expect(block).toBeUndefined();
  });

  it("rate-limits: a second consequential op in the same window does not spawn again", async () => {
    const fake = fakeClassifier({ needQuestion: true, question: "Q?" });
    const h = await load({ readConfig: () => cfg({ classifier: true }), classify: fake.classify });

    const first = await toolCall(h, "edit", { path: "src/a.ts" });
    const second = await toolCall(h, "write", { path: "src/b.ts" });

    expect(fake.calls()).toBe(1); // second op reused the window → no spawn
    expect(first?.block).toBe(true);
    expect(second).toBeUndefined();
  });

  it("is suppressed headless — no UI means no one to answer, so it never fires", async () => {
    const fake = fakeClassifier({ needQuestion: true, question: "Q?" });
    const h = await load({ readConfig: () => cfg({ classifier: true }), classify: fake.classify });
    h.hasUI = false;

    const block = await toolCall(h, "edit", { path: "src/a.ts" });

    expect(fake.calls()).toBe(0);
    expect(block).toBeUndefined();
  });
});

// --- detour counter: fires past threshold, then rate-limits ----------------

describe("detour counter (T-227)", () => {
  it("appends the nudge once the read/search count crosses the threshold", async () => {
    const h = await load({ readConfig: () => cfg({ detourThreshold: 3 }) });

    expect(textBlocks(await readResult(h, 1))).toBe(1); // count 1 — no nudge
    expect(textBlocks(await readResult(h, 2))).toBe(1); // count 2 — no nudge
    const crossing = await readResult(h, 3); // count 3 == threshold — nudge

    expect(textBlocks(crossing)).toBe(2);
    const nudge = crossing.content.map((c) => c.text ?? "").join("\n");
    expect(nudge).toContain("drift check");
    expect(nudge).toContain("3 reads/searches");
  });

  it("rate-limits: does not nudge again within the same window", async () => {
    const h = await load({ readConfig: () => cfg({ detourThreshold: 2 }) });
    await readResult(h, 1);
    expect(textBlocks(await readResult(h, 2))).toBe(2); // crosses — nudge
    expect(textBlocks(await readResult(h, 3))).toBe(1); // still past threshold, but rate-limited
  });

  it("resets on a real edit, so a later detour can nudge again", async () => {
    const h = await load({ readConfig: () => cfg({ detourThreshold: 2 }) });
    await readResult(h, 1);
    expect(textBlocks(await readResult(h, 2))).toBe(2); // nudge
    await editResult(h); // progress resets the count AND forgets the rate-limit key

    expect(textBlocks(await readResult(h, 3))).toBe(1); // count 1 again
    expect(textBlocks(await readResult(h, 4))).toBe(2); // count 2 — nudges again
  });

  it("a FAILED edit does not reset the counter", async () => {
    const h = await load({ readConfig: () => cfg({ detourThreshold: 3 }) });
    await readResult(h, 1);
    await readResult(h, 2);
    await editResult(h, true); // failed edit — nothing changed, no reset
    expect(textBlocks(await readResult(h, 3))).toBe(2); // count 3 — nudge
  });

  it("is OFF when disabled in config", async () => {
    const h = await load({ readConfig: () => cfg({ detour: false, detourThreshold: 1 }) });
    expect(textBlocks(await readResult(h, 1))).toBe(1); // no nudge even past threshold
  });
});

// --- night mode suppresses both --------------------------------------------

describe("night quiet window suppresses both (T-227)", () => {
  it("blocks nothing and appends nothing at 3am with the default window", async () => {
    const fake = fakeClassifier({ needQuestion: true, question: "Q?" });
    const h = createHarness();
    await h.load((pi) => {
      registerDrift(pi, {
        now: () => NIGHT,
        readConfig: () => ({
          ...DEFAULT_CONFIG,
          classifier: true,
          detour: true,
          detourThreshold: 1,
        }),
        classify: fake.classify,
      });
    });

    const block = await toolCall(h, "edit", { path: "src/a.ts" });
    expect(block).toBeUndefined();
    expect(fake.calls()).toBe(0); // night gate short-circuits before any spawn

    const read = await readResult(h, 1); // count 1 == threshold, but night
    expect(textBlocks(read)).toBe(1); // no nudge at night
  });
});

// --- unit: candidate detection ---------------------------------------------

describe("candidateOp", () => {
  it("treats edits/writes/patches as candidates", () => {
    expect(candidateOp("edit", { path: "a.ts" })?.label).toBe("edit a.ts");
    expect(candidateOp("write", { path: "b.ts" })?.label).toBe("write b.ts");
    expect(candidateOp("apply_patch", {})?.label).toBe("apply_patch");
    expect(candidateOp("ast_edit", { op: "apply", paths: ["a.ts"] })?.label).toContain("a.ts");
  });
  it("ignores reads/searches and a non-apply ast_edit", () => {
    expect(candidateOp("read", { path: "a.ts" })).toBeUndefined();
    expect(candidateOp("grep", { pattern: "x" })).toBeUndefined();
    expect(candidateOp("ast_edit", { op: "search" })).toBeUndefined();
  });
  it("flags destructive bash but not harmless bash", () => {
    expect(candidateOp("bash", { command: "rm -rf build" })).toBeDefined();
    expect(candidateOp("bash", { command: "git reset --hard HEAD~1" })).toBeDefined();
    expect(candidateOp("bash", { command: "git push origin main --force" })).toBeDefined();
    expect(candidateOp("bash", { command: "drop table users" })).toBeDefined();
    expect(candidateOp("bash", { command: "ls -la" })).toBeUndefined();
    expect(candidateOp("bash", { command: "npm test" })).toBeUndefined();
  });
});

// --- unit: detour classification -------------------------------------------

describe("classifyTool", () => {
  it("increments on reads/searches", () => {
    expect(classifyTool("read", {})).toBe("increment");
    expect(classifyTool("grep", {})).toBe("increment");
    expect(classifyTool("glob", {})).toBe("increment");
    expect(classifyTool("ast_edit", { op: "search" })).toBe("increment");
  });
  it("resets on mutations", () => {
    expect(classifyTool("edit", {})).toBe("reset");
    expect(classifyTool("write", {})).toBe("reset");
    expect(classifyTool("apply_patch", {})).toBe("reset");
    expect(classifyTool("ast_edit", { op: "apply" })).toBe("reset");
  });
  it("ignores everything else", () => {
    expect(classifyTool("bash", {})).toBe("ignore");
    expect(classifyTool("goal", {})).toBe("ignore");
  });
});

describe("DetourCounter", () => {
  it("counts reads, resets on edits, and reports crossings", () => {
    const c = new DetourCounter();
    c.record("read", {});
    c.record("grep", {});
    expect(c.value).toBe(2);
    expect(c.crossed(2)).toBe(true);
    expect(c.crossed(3)).toBe(false);
    c.record("edit", {});
    expect(c.value).toBe(0);
    expect(c.crossed(1)).toBe(false);
  });
});

describe("detourNudge", () => {
  it("names the count and asks to restate the plan or ask", () => {
    const n = detourNudge(9);
    expect(n).toContain("9 reads/searches");
    expect(n).toContain("Restate the plan");
    expect(n).toContain("clarifying question");
  });
});

// --- unit: decision parsing ------------------------------------------------

describe("parseDecision", () => {
  it("accepts a well-formed decision", () => {
    expect(parseDecision('{"needQuestion":true,"question":"Which env?"}')).toEqual({
      needQuestion: true,
      question: "Which env?",
    });
  });
  it("rejects malformed or off-schema output", () => {
    expect(parseDecision(undefined)).toBeUndefined();
    expect(parseDecision("not json")).toBeUndefined();
    expect(parseDecision('{"needQuestion":"yes"}')).toBeUndefined();
    expect(parseDecision('{"question":"x"}')).toBeUndefined();
  });
});

describe("buildPrompt", () => {
  it("includes the action label and falls back for empty context", () => {
    const p = buildPrompt("", { label: "edit a.ts" });
    expect(p).toContain("edit a.ts");
    expect(p).toContain("no recent task context");
  });
});

// --- unit: nag primitives --------------------------------------------------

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
    rl.reset("k");
    expect(rl.allow("k", 1600)).toBe(true); // reset lets it fire immediately
  });
});
