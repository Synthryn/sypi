import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SelectListTheme } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { profilePath, resetProfileWatch, setActiveProfile } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { buildReviewBoard } from "./index.ts";
import { DEFAULT_MIN_STEPS, normalizeSteps, planMinSteps, renderPlan } from "./plan.ts";
import { resolveTaskTarget } from "./taskstore.ts";

/** Task files (`<prefix>-<n>.md`) currently in the store for `cwd`, sorted. */
function taskFiles(cwd: string): string[] {
  const { dir } = resolveTaskTarget(cwd);
  try {
    return readdirSync(dir)
      .filter((name) => /^[A-Za-z][A-Za-z0-9]*-\d+\.md$/.test(name))
      .toSorted();
  } catch {
    return [];
  }
}

/** Read a created task file's raw text. */
function readTaskFile(cwd: string, name: string): string {
  return readFileSync(join(resolveTaskTarget(cwd).dir, name), "utf8");
}

describe("jardopi-plan", () => {
  let h: Harness;

  beforeEach(async () => {
    resetProfileWatch();
    h = createHarness();
    await h.load(extension);
  });

  // ── pure model ─────────────────────────────────────────────────────────────

  it("renders a plan as a numbered ASCII list", () => {
    expect(renderPlan({ steps: ["first", "second"], approved: false })).toBe("1. first\n2. second");
    expect(renderPlan({ title: "ship v1", steps: ["a"], approved: false })).toBe(
      "Plan: ship v1\n1. a",
    );
  });

  it("normalizeSteps trims and drops blank steps", () => {
    expect(normalizeSteps([" a ", "", "  ", "b"])).toEqual(["a", "b"]);
  });

  it("normalizeSteps collapses embedded newlines/whitespace to one line", () => {
    // A model-drafted multi-line step must not survive as a bare frontmatter line.
    expect(normalizeSteps(["Refactor parser\nand add tests"])).toEqual([
      "Refactor parser and add tests",
    ]);
    expect(normalizeSteps(["a\t \n b"])).toEqual(["a b"]);
  });

  // ── draft (writes nothing) ──────────────────────────────────────────────────

  it("op:draft renders a numbered plan and writes NO task files", async () => {
    const result = await h.callTool("plan", { op: "draft", steps: ["do x", "do y", "do z"] });
    expect(result.isError).not.toBe(true);
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("1. do x");
    expect(text).toContain("2. do y");
    expect(text).toContain("3. do z");
    // Nothing is materialized before approval.
    expect(taskFiles(h.cwd)).toEqual([]);
    // A draft persists a session entry and shows a footer.
    expect(h.entries.some((e) => e.customType === "jardopi.plan")).toBe(true);
    expect(h.statuses.get("jardopi-plan")).toBe("plan: 3 steps (draft)");
  });

  it("op:draft rejects an empty step list", async () => {
    const result = await h.callTool("plan", { op: "draft", steps: ["   ", ""] });
    expect(result.isError).toBe(true);
  });

  it("op:show reflects the current draft, else reports none", async () => {
    expect((await h.callTool("plan", { op: "show" })).content[0]?.text).toBe("no active plan");
    await h.callTool("plan", { op: "draft", steps: ["a", "b"], title: "T" });
    expect((await h.callTool("plan", { op: "show" })).content[0]?.text).toBe("Plan: T\n1. a\n2. b");
  });

  // ── approve (materializes into the task-file shape) ──────────────────────────

  it("op:approve materializes each step as a task in the on-disk task-file shape", async () => {
    await h.callTool("plan", { op: "draft", steps: ["build the parser", "wire the CLI"] });
    const result = await h.callTool("plan", { op: "approve" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("2 tasks created");

    const files = taskFiles(h.cwd);
    expect(files).toEqual(["T-001.md", "T-002.md"]);

    const first = readTaskFile(h.cwd, "T-001.md");
    expect(first.startsWith("---\n")).toBe(true);
    expect(first).toContain("id: T-001");
    expect(first).toContain("title: build the parser");
    expect(first).toContain("status: todo");
    expect(first).toContain("assignee: null");
    expect(first).toContain("priority: null");
    expect(first).toContain("tags: []");
    expect(first).toContain("depends_on: []");
    expect(first).toContain("## Goal");
    expect(first).toContain("## Acceptance Criteria");
    expect(first).toContain("- [ ]");
    expect(first).toContain("## Progress");
    expect(readTaskFile(h.cwd, "T-002.md")).toContain("title: wire the CLI");

    // Footer clears once approved; a second approve is idempotent.
    expect(h.statuses.has("jardopi-plan")).toBe(false);
    const again = await h.callTool("plan", { op: "approve" });
    expect(again.content[0]?.text).toContain("already approved");
    expect(taskFiles(h.cwd)).toEqual(["T-001.md", "T-002.md"]);
  });

  it("op:approve with no plan is an error", async () => {
    const result = await h.callTool("plan", { op: "approve" });
    expect(result.isError).toBe(true);
  });

  it("a step title that needs YAML quoting round-trips (parse-safe)", async () => {
    await h.callTool("plan", { op: "draft", steps: ["fix: the thing"] });
    await h.callTool("plan", { op: "approve" });
    // "fix: the thing" contains ": " so it must be quoted in frontmatter.
    expect(readTaskFile(h.cwd, "T-001.md")).toContain('title: "fix: the thing"');
  });

  // ── review board (centered) ──────────────────────────────────────────────────

  const IDENTITY_LIST_THEME: SelectListTheme = {
    selectedPrefix: (t) => t,
    selectedText: (t) => t,
    description: (t) => t,
    scrollInfo: (t) => t,
    noMatch: (t) => t,
  };

  it("the review board renders the plan steps as its body and the review actions as choices", () => {
    const board = buildReviewBoard(
      { title: "ship v1", steps: ["do x", "do y"], approved: false },
      IDENTITY_LIST_THEME,
      () => {},
    );
    const text = board.render(80).join("\n");
    // The plan is shown (no notify-dump) — title + numbered steps.
    expect(text).toContain("Plan: ship v1");
    expect(text).toContain("1. do x");
    expect(text).toContain("2. do y");
    // The review actions are the board's choices.
    expect(text).toContain("approve");
    expect(text).toContain("edit step");
    expect(text).toContain("add step");
    expect(text).toContain("delete step");
  });

  it("the review board resolves the chosen action, and escape resolves undefined", () => {
    let picked: string | undefined = "unset";
    const board = buildReviewBoard(
      { steps: ["only"], approved: false },
      IDENTITY_LIST_THEME,
      (action) => {
        picked = action;
      },
    );
    board.render(80); // realize the list before driving it
    board.handleInput?.("\r"); // enter selects the first row (approve)
    expect(picked).toBe("approve");
    picked = "unset";
    board.handleInput?.("\x1b"); // esc cancels
    expect(picked).toBeUndefined();
  });

  // ── /plan command: inline review + edit before approval ──────────────────────

  it("/plan edits a step inline before approval, then approve seeds the edited task", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a", "b", "c"] });
    h.queueCustom("edit"); // review board action
    h.queueCustom("2"); // step number (centered form)
    h.queueCustom("B-edited"); // new text (centered form)
    h.queueCustom("approve"); // review board action
    await h.runCommand("plan");

    const files = taskFiles(h.cwd);
    expect(files).toEqual(["T-001.md", "T-002.md", "T-003.md"]);
    expect(readTaskFile(h.cwd, "T-002.md")).toContain("title: B-edited");
    expect(readTaskFile(h.cwd, "T-001.md")).toContain("title: a");
    expect(readTaskFile(h.cwd, "T-003.md")).toContain("title: c");
  });

  it("/plan add + delete edit the step list before approval", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a", "b"] });
    h.queueCustom("add"); // review board action
    h.queueCustom("c"); // new step text (centered form)
    h.queueCustom("delete"); // review board action
    h.queueCustom("1"); // step number (centered form)
    h.queueCustom("approve"); // review board action
    await h.runCommand("plan");

    // started [a,b] -> add c -> [a,b,c] -> delete #1 -> [b,c]
    expect(taskFiles(h.cwd)).toEqual(["T-001.md", "T-002.md"]);
    expect(readTaskFile(h.cwd, "T-001.md")).toContain("title: b");
    expect(readTaskFile(h.cwd, "T-002.md")).toContain("title: c");
  });

  it("/plan cancel writes nothing", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a", "b"] });
    h.queueCustom(undefined); // review board dismissed (esc)
    await h.runCommand("plan");
    expect(taskFiles(h.cwd)).toEqual([]);
    expect(h.notifications.at(-1)?.message).toBe("plan not approved — nothing written");
  });

  it("/plan approve seeds tasks from the current draft", async () => {
    await h.callTool("plan", { op: "draft", steps: ["only"] });
    await h.runCommand("plan", "approve");
    expect(taskFiles(h.cwd)).toEqual(["T-001.md"]);
    expect(h.notifications.at(-1)?.message).toContain("T-001");
  });

  it("/plan clear discards the draft with nothing written", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a"] });
    await h.runCommand("plan", "clear");
    expect(h.statuses.has("jardopi-plan")).toBe(false);
    expect((await h.callTool("plan", { op: "show" })).content[0]?.text).toBe("no active plan");
    expect(taskFiles(h.cwd)).toEqual([]);
  });

  it("bare /plan with no active plan shows usage", async () => {
    await h.runCommand("plan");
    expect(h.notifications.at(-1)?.message).toContain("editable plan");
    expect(h.sentMessages.length).toBe(0);
  });

  // ── /plan <task> injects a drafting turn (model's own turn, no LLM here) ──────

  it("/plan <task> asks the agent to draft (idle → immediate turn, no options)", async () => {
    await h.runCommand("plan", "add rate limiting to the API");
    expect(h.sentMessages.length).toBe(1);
    const message = h.sentMessages[0] as { content?: unknown; options?: unknown };
    expect(String(message.content)).toContain("add rate limiting to the API");
    expect(String(message.content)).toContain("plan op:draft");
    expect(message.options).toBeUndefined();
    // No plan drafted yet, no tasks written.
    expect(taskFiles(h.cwd)).toEqual([]);
  });

  it("/plan start asks what to plan instead of drafting for the literal word 'start'", async () => {
    h.queueCustom("add rate limiting to the API"); // centered "what to plan" form
    await h.runCommand("plan", "start");
    expect(h.sentMessages.length).toBe(1);
    const message = h.sentMessages[0] as { content?: unknown };
    expect(String(message.content)).toContain("add rate limiting to the API");
    expect(String(message.content)).not.toContain("for: start");
  });

  it("/plan begin with no answer drafts nothing (graceful ask, no vague prompt)", async () => {
    // Harness custom queue defaults to undefined when empty — simulates an escaped form.
    await h.runCommand("plan", "begin");
    expect(h.sentMessages.length).toBe(0);
    expect(h.notifications.at(-1)?.message).toBe("plan: no goal given — nothing drafted");
  });

  it("/plan start with no UI notifies instead of prompting or drafting", async () => {
    const command = h.commands.get("plan");
    if (command === undefined) throw new Error("plan command not registered");
    const noUiCtx: ExtensionContext = { ...h.ctx, hasUI: false };
    await command.handler("start", noUiCtx);
    expect(h.sentMessages.length).toBe(0);
    expect(h.notifications.at(-1)?.message).toContain("what do you want to plan");
  });

  it("/plan <task> steers when the agent is streaming", async () => {
    const command = h.commands.get("plan");
    if (command === undefined) throw new Error("plan command not registered");
    const streamingCtx: ExtensionContext = { ...h.ctx, isIdle: () => false };
    await command.handler("do the thing", streamingCtx);
    const message = h.sentMessages[0] as { options?: unknown };
    expect(message.options).toEqual({ deliverAs: "steer" });
  });

  // ── session restore ──────────────────────────────────────────────────────────

  it("restores the active draft from session entries on session_start", async () => {
    h.entries.push({
      type: "custom",
      customType: "jardopi.plan",
      data: { plan: { steps: ["restored 1", "restored 2"], approved: false } },
    });
    await h.emit("session_start", { type: "session_start", reason: "resume" });
    expect(h.statuses.get("jardopi-plan")).toBe("plan: 2 steps (draft)");
    expect((await h.callTool("plan", { op: "show" })).content[0]?.text).toBe(
      "1. restored 1\n2. restored 2",
    );
  });

  // ── profile toggle (plan.minSteps, read defensively) ─────────────────────────

  it("planMinSteps defaults when the profile carries no plan.minSteps", () => {
    expect(planMinSteps(h.cwd)).toBe(DEFAULT_MIN_STEPS);
  });

  it("planMinSteps honors a profile's plan.minSteps override", () => {
    // The `plan` key is not in core's profile schema yet (tolerated, read
    // defensively) — write the profile file directly and activate it.
    writeFileSync(profilePath("planner"), `${JSON.stringify({ plan: { minSteps: 5 } })}\n`);
    setActiveProfile("planner");
    expect(planMinSteps(h.cwd)).toBe(5);
  });
});
