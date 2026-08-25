/**
 * The surface half only: the tool, the `/plan` command, the review board, and
 * restoring a draft on resume. The plan model and the approval write are
 * asserted in the core suite.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Form, type ExtensionContext, type Theme } from "@synthryn/sypi-coding-agent/extension-api";
import type { Component, RenderContext, RenderedRegion, SelectListTheme } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import { materializeTasks, openStore } from "./tasks/store.ts";
import extension, {
  buildReviewBoard,
  normalizeSteps,
  renderPlan,
  taskGroupForPlan,
} from "./index.ts";

/** Task files (`<prefix>-<n>.md`) currently in the store for `cwd`, sorted. */
function taskFiles(cwd: string): string[] {
  const { tasksDir } = openStore(cwd);
  try {
    return readdirSync(tasksDir)
      .filter((name) => /^[A-Za-z][A-Za-z0-9]*-\d+\.md$/.test(name))
      .toSorted();
  } catch {
    return [];
  }
}

/** Read a created task file's raw text. */
function readTaskFile(cwd: string, name: string): string {
  return readFileSync(join(openStore(cwd).tasksDir, name), "utf8");
}

/** Placeholder review-choice resolver, replaced synchronously before any use. */
function noopReviewChoice(_action: string | undefined): void {}

function fallbackBoardContext(
  h: Harness,
  values: readonly unknown[],
  overlays: Array<boolean | undefined>,
): ExtensionContext {
  const queue = [...values];
  const base = h.ctx as unknown as Record<string, unknown>;
  const ui = base["ui"] as Record<string, unknown>;
  return {
    ...base,
    ui: {
      ...ui,
      runBoard: undefined,
      custom: async (
        _factory: unknown,
        options?: { readonly overlay?: boolean },
      ): Promise<unknown> => {
        overlays.push(options?.overlay);
        return queue.shift();
      },
    },
  } as unknown as ExtensionContext;
}

describe("sypi-plan", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("owns normalized numbered plan rendering", () => {
    expect(normalizeSteps([" a ", "", "Refactor parser\nand add tests"])).toEqual([
      "a",
      "Refactor parser and add tests",
    ]);
    expect(renderPlan({ title: "ship", steps: ["a"], approved: false })).toBe("plan: ship\n1. a");
    expect(renderPlan({ steps: ["a"], approved: true, taskIds: ["T-001"] })).toContain(
      "approved -> T-001",
    );
    expect(taskGroupForPlan({ title: "Ship v1", steps: ["a"] })).toBe("plan:ship-v1");
  });

  it("reads planning threshold from host-scoped settings", async () => {
    h.scopedSettings.set("plan", { minSteps: 5 });
    await h.runCommand("plan", "ship it");
    expect(String(h.sentMessages[0]?.content)).toContain("tasks of 5+ steps");
  });

  it("takes public host types and theme selection through the extension SDK", () => {
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(source).toContain('from "@synthryn/sypi-coding-agent/extension-api"');
    expect(source).not.toContain('from "@synthryn/sypi-coding-agent"');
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
    expect(h.entries.some((e) => e.customType === "sypi.plan")).toBe(true);
    expect(h.statuses.get("sypi-plan")).toBe("plan: 3 steps (draft)");
    expect(text).toContain("task group: plan:do-x");
  });

  it("op:draft rejects an empty step list", async () => {
    const result = await h.callTool("plan", { op: "draft", steps: ["   ", ""] });
    expect(result.isError).toBe(true);
  });

  it("rejects an escaped ordna task directory before creating it", () => {
    const outside = `${h.cwd}-outside`;
    mkdirSync(join(h.cwd, ".ordna"));
    writeFileSync(join(h.cwd, ".ordna", "config.yaml"), `tasksDir: ../${basename(outside)}\n`);

    expect(() => materializeTasks(h.cwd, ["do not escape"])).toThrow(
      /tasksDir must be a nonempty relative path/,
    );
    expect(existsSync(outside)).toBe(false);
  });

  it("op:show reflects the current draft, else reports none", async () => {
    expect((await h.callTool("plan", { op: "show" })).content[0]?.text).toBe("no active plan");
    await h.callTool("plan", { op: "draft", steps: ["a", "b"], title: "T" });
    expect((await h.callTool("plan", { op: "show" })).content[0]?.text).toBe(
      "plan: T\n1. a\n2. b\ntask group: plan:t",
    );
  });

  // ── the model cannot approve its own plan ────────────────────────────────────

  it("offers the model no approve op — the op union is draft/show/clear", () => {
    const tool = h.tools.get("plan");
    if (tool === undefined) throw new Error("plan tool not registered");
    const schema = tool.parameters as {
      properties: { op: { anyOf: { const: string }[]; description: string } };
    };
    expect(schema.properties.op.anyOf.map((member) => member.const)).toEqual([
      "draft",
      "show",
      "clear",
    ]);
    expect(schema.properties.op.description).not.toContain("approve");
    // The description must not advertise an op the schema would reject.
    expect(tool.description).not.toContain("op:approve");
  });

  it("refuses an approve call instead of approving or falling through to clear", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a", "b"] });
    const result = await h.callTool("plan", { op: "approve" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("only the user approves");
    // Nothing materialized, and the draft is still open with its gate live.
    expect(taskFiles(h.cwd)).toEqual([]);
    expect(h.statuses.get("sypi-plan")).toBe("plan: 2 steps (draft)");
    const blocked = await h.emitToolCall({
      toolName: "edit",
      toolCallId: "call-after-approve",
      input: { path: "x.ts" },
    });
    expect(blocked?.block).toBe(true);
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
    expect(text).toContain("plan: ship v1");
    expect(text).toContain("1. do x");
    expect(text).toContain("2. do y");
    // The footer tells the reviewer that approve seeds the steps as tasks.
    expect(text).toContain("approve adds 2 tasks to shared /tasks (group: plan:ship-v1)");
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
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    board.render(80, context);
    expect(board.pointerPolicy).toBe("full");
    regions[0]?.handlePointer({
      kind: "activate",
      column: 0,
      row: 0,
    });
    expect(picked).toBe("approve");
    picked = "unset";
    board.handleInput?.("\x1b"); // esc cancels
    expect(picked).toBeUndefined();
  });

  it("the review board's advertised `q` actually cancels", () => {
    let picked: string | undefined = "unset";
    const board = buildReviewBoard(
      { steps: ["only"], approved: false },
      IDENTITY_LIST_THEME,
      (action) => {
        picked = action;
      },
    );
    board.render(80);
    board.handleInput?.("q");
    expect(picked).toBeUndefined();
  });

  it("keeps the goal input centered when the host has no runBoard seam", async () => {
    const overlays: Array<boolean | undefined> = [];
    const command = h.commands.get("plan");
    if (command === undefined) throw new Error("plan command not registered");

    await command.handler(
      "start",
      fallbackBoardContext(h, ["add rate limiting to the API"], overlays),
    );

    expect(overlays).toEqual([true]);
  });

  it("uses the shared Form for goal text while keeping printable q as input", async () => {
    const command = h.commands.get("plan");
    if (command === undefined) throw new Error("plan command not registered");
    const base = h.ctx as unknown as Record<string, unknown>;
    const ui = base["ui"] as Record<string, unknown>;
    const theme = ui["theme"] as Theme;
    const ctx = {
      ...base,
      ui: {
        ...ui,
        runBoard: async (rawOptions: unknown): Promise<unknown> => {
          const options = rawOptions as {
            readonly factory: (
              tui: { requestRender(): void },
              theme: Theme,
              keybindings: unknown,
              done: (value: unknown) => void,
            ) => Component;
          };
          return new Promise((resolve) => {
            const component = options.factory(
              { requestRender: (): void => {} },
              theme,
              undefined,
              (value): void => resolve({ route: "overlay", value }),
            );
            expect(component).toBeInstanceOf(Form);
            component.handleInput?.("q");
            component.handleInput?.("\r");
          });
        },
      },
    } as unknown as ExtensionContext;

    await command.handler("start", ctx);

    expect(String(h.sentMessages.at(-1)?.content)).toContain("for: q");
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
    h.queueConfirm(true); // accept the delete
    h.queueCustom("approve"); // review board action
    await h.runCommand("plan");

    // started [a,b] -> add c -> [a,b,c] -> delete #1 -> [b,c]
    expect(taskFiles(h.cwd)).toEqual(["T-001.md", "T-002.md"]);
    expect(readTaskFile(h.cwd, "T-001.md")).toContain("title: b");
    expect(readTaskFile(h.cwd, "T-002.md")).toContain("title: c");
  });

  it("/plan delete step asks for confirmation, and a no leaves every step untouched", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a", "b", "c"] });
    h.queueCustom("delete"); // review board action
    h.queueCustom("2"); // step number (centered form)
    h.queueConfirm(false); // refuse the delete
    h.queueCustom(undefined); // dismiss the next review board
    await h.runCommand("plan");

    expect(h.confirmations.at(-1)).toEqual({
      title: "delete step",
      message: "delete step 2: b",
    });
    // The draft survived the refused delete, gate and all.
    expect((await h.callTool("plan", { op: "show" })).content[0]?.text).toBe(
      "1. a\n2. b\n3. c\ntask group: plan:a",
    );
    expect(h.statuses.get("sypi-plan")).toBe("plan: 3 steps (draft)");
    // Approving now seeds the ORIGINAL list — nothing was removed.
    await h.runCommand("plan", "approve");
    expect(taskFiles(h.cwd)).toEqual(["T-001.md", "T-002.md", "T-003.md"]);
    expect(readTaskFile(h.cwd, "T-002.md")).toContain("title: b");
  });

  it("/plan cancel writes nothing", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a", "b"] });
    h.queueCustom(undefined); // review board dismissed (esc)
    await h.runCommand("plan");
    expect(taskFiles(h.cwd)).toEqual([]);
    expect(h.notifications.at(-1)?.message).toBe("plan not approved — nothing written");
  });

  it("reports (not silently discards) a review action chosen against a plan a concurrent draft replaced", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a", "b"] });

    // Held open until we choose to resolve it — controls exactly when the
    // pending review board "answers" relative to the concurrent draft below.
    let resolveReviewChoice: (action: string | undefined) => void = noopReviewChoice;
    const reviewChoice = new Promise<string | undefined>((resolve) => {
      resolveReviewChoice = resolve;
    });
    h.queueCustom(reviewChoice); // review board action — the user hasn't picked yet
    h.queueCustom(undefined); // the next loop iteration's board, dismissed

    // `runCommand`/`review` run synchronously up to `const current = plan`
    // and the `await` on the still-open board, so `current` is guaranteed to
    // have captured the OLD plan before this call returns.
    const reviewCall = h.runCommand("plan");

    // A concurrent draft replaces the module-level plan while the board above
    // is still showing the old one to the user.
    await h.callTool("plan", { op: "draft", steps: ["x", "y", "z"] });

    // The user's stale board now resolves with a choice made against the
    // plan they were actually looking at, which is no longer the live one.
    resolveReviewChoice("edit");
    await reviewCall;

    expect(
      h.notifications.some((n) => n.message.includes("plan changed while you were reviewing it")),
    ).toBe(true);
    // The stale choice never lands on the new draft.
    expect((await h.callTool("plan", { op: "show" })).content[0]?.text).toBe(
      "1. x\n2. y\n3. z\ntask group: plan:x",
    );
    expect(taskFiles(h.cwd)).toEqual([]);
  });

  it("/plan approve is the only approval path, and it still materializes the steps", async () => {
    await h.callTool("plan", { op: "draft", steps: ["build the parser", "wire the CLI"] });
    await h.runCommand("plan", "approve");
    expect(taskFiles(h.cwd)).toEqual(["T-001.md", "T-002.md"]);
    expect(readTaskFile(h.cwd, "T-001.md")).toContain("title: build the parser");
    expect(readTaskFile(h.cwd, "T-002.md")).toContain("title: wire the CLI");
    expect(readTaskFile(h.cwd, "T-001.md")).toContain("plan:build-the-parser");
    expect(readTaskFile(h.cwd, "T-002.md")).toContain("plan:build-the-parser");
    expect(h.notifications.at(-1)?.message).toContain("T-001");
    // Approved, so the footer clears and the draft gate stops blocking.
    expect(h.statuses.has("sypi-plan")).toBe(false);
    expect(
      await h.emitToolCall({
        toolName: "edit",
        toolCallId: "call-approved",
        input: { path: "x.ts" },
      }),
    ).toBeUndefined();
    // A second /plan approve is idempotent, not a second set of tasks.
    await h.runCommand("plan", "approve");
    expect(taskFiles(h.cwd)).toEqual(["T-001.md", "T-002.md"]);
  });

  it("keeps the approved task group visible in plan state and task files", async () => {
    await h.callTool("plan", {
      op: "draft",
      title: "Ship v1",
      steps: ["build", "test"],
    });
    await h.runCommand("plan", "approve");

    const shown = await h.callTool("plan", { op: "show" });
    expect(shown.content[0]?.text).toContain("task group: plan:ship-v1");
    expect(shown.content[0]?.text).toContain("approved -> T-001, T-002");
    expect(readTaskFile(h.cwd, "T-001.md")).toContain("plan:ship-v1");
    expect(readTaskFile(h.cwd, "T-002.md")).toContain("plan:ship-v1");
  });

  it("approves a legacy session draft without taskGroup", async () => {
    h.entries.push({
      type: "custom",
      customType: "sypi.plan",
      data: { plan: { steps: ["legacy step"], approved: false } },
    });
    await h.emit("session_start", { type: "session_start", reason: "resume" });
    await h.runCommand("plan", "approve");

    expect(readTaskFile(h.cwd, "T-001.md")).toContain("plan:legacy-step");
  });

  it("/plan clear discards the draft with nothing written", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a"] });
    h.queueConfirm(true);
    await h.runCommand("plan", "clear");
    expect(h.statuses.has("sypi-plan")).toBe(false);
    expect((await h.callTool("plan", { op: "show" })).content[0]?.text).toBe("no active plan");
    expect(taskFiles(h.cwd)).toEqual([]);
  });

  it("/plan clear asks for confirmation, and a no keeps the draft and its gate", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a", "b"] });
    h.queueConfirm(false);
    await h.runCommand("plan", "clear");
    expect(h.confirmations.at(-1)).toEqual({
      title: "clear plan",
      message: "discard the 2-step plan?",
    });
    // The draft survived the refused clear, status and all.
    expect((await h.callTool("plan", { op: "show" })).content[0]?.text).toBe(
      "1. a\n2. b\ntask group: plan:a",
    );
    expect(h.statuses.get("sypi-plan")).toBe("plan: 2 steps (draft)");
    // The draft gate is still live — nothing was cleared.
    const blocked = await h.emitToolCall({
      toolName: "edit",
      toolCallId: "call-clear-refused",
      input: { path: "x.ts" },
    });
    expect(blocked?.block).toBe(true);
  });

  it("bare /plan with no active plan shows usage", async () => {
    await h.runCommand("plan");
    expect(h.notifications.at(-1)?.message).toContain("shared task board workflow");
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

  // ── draft tool gate (tool_call hook) ─────────────────────────────────────────

  const emitCall = (
    toolName: string,
    input: Record<string, unknown>,
  ): ReturnType<Harness["emitToolCall"]> =>
    h.emitToolCall({ toolName, toolCallId: `call-${toolName}`, input });

  it("blocks file-mutating tools while a draft awaits approval", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a", "b"] });
    for (const toolName of ["edit", "write", "ast_edit", "apply_patch"]) {
      const blocked = await emitCall(toolName, { path: "x.ts" });
      expect(blocked?.block).toBe(true);
      expect(blocked?.reason).toContain("plan gate");
      // The remedy points at the user's /plan, never at an approve op.
      expect(blocked?.reason).toContain("/plan");
      expect(blocked?.reason).not.toContain("op:approve");
    }
  });

  it("leaves read tools and read-only bash unblocked during a draft", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a", "b"] });
    expect(await emitCall("read", { path: "x.ts" })).toBeUndefined();
    expect(await emitCall("grep", { pattern: "foo" })).toBeUndefined();
    expect(await emitCall("bash", { command: "grep -rn foo ." })).toBeUndefined();
  });

  it("blocks a bash command with write intent during a draft", async () => {
    await h.callTool("plan", { op: "draft", steps: ["a"] });
    const blocked = await emitCall("bash", { command: "echo hi > out.txt" });
    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain("read-only commands are fine");
  });

  it("does not gate with no plan, after approval, or after clear", async () => {
    expect(await emitCall("edit", { path: "x.ts" })).toBeUndefined();
    await h.callTool("plan", { op: "draft", steps: ["a"] });
    await h.runCommand("plan", "approve");
    expect(await emitCall("edit", { path: "x.ts" })).toBeUndefined();
    await h.callTool("plan", { op: "draft", steps: ["b"] });
    await h.callTool("plan", { op: "clear" });
    expect(await emitCall("write", { path: "y.ts" })).toBeUndefined();
  });

  it("the gate survives a resume with an unapproved draft", async () => {
    h.entries.push({
      type: "custom",
      customType: "sypi.plan",
      data: { plan: { steps: ["restored"], approved: false } },
    });
    await h.emit("session_start", { type: "session_start", reason: "resume" });
    const blocked = await emitCall("edit", { path: "x.ts" });
    expect(blocked?.block).toBe(true);
  });

  // ── token cost of the mode ───────────────────────────────────────────────────

  it("meters the mode's injected tokens and reports the cost on clear", async () => {
    const draft = await h.callTool("plan", { op: "draft", steps: ["a", "b"] });
    const afterDraft = (draft.details as { modeTokens: number }).modeTokens;
    expect(afterDraft).toBeGreaterThan(0);

    await emitCall("edit", { path: "x.ts" }); // blocked — the reason is charged too
    const show = await h.callTool("plan", { op: "show" });
    const details = show.details as { modeTokens: number; descriptionTokens: number };
    expect(details.modeTokens).toBeGreaterThan(afterDraft);
    expect(details.descriptionTokens).toBeGreaterThan(0);

    const cleared = await h.callTool("plan", { op: "clear" });
    expect(cleared.content[0]?.text).toContain("plan mode cost");
  });

  it("restores the meter across a resume", async () => {
    h.entries.push({
      type: "custom",
      customType: "sypi.plan",
      data: { plan: { steps: ["restored"], approved: false }, modeTokens: 42 },
    });
    await h.emit("session_start", { type: "session_start", reason: "resume" });
    const show = await h.callTool("plan", { op: "show" });
    expect((show.details as { modeTokens: number }).modeTokens).toBeGreaterThanOrEqual(42);
  });

  // ── session restore ──────────────────────────────────────────────────────────

  it("restores the active draft from session entries on session_start", async () => {
    h.entries.push({
      type: "custom",
      customType: "sypi.plan",
      data: { plan: { steps: ["restored 1", "restored 2"], approved: false } },
    });
    await h.emit("session_start", { type: "session_start", reason: "resume" });
    expect(h.statuses.get("sypi-plan")).toBe("plan: 2 steps (draft)");
    expect((await h.callTool("plan", { op: "show" })).content[0]?.text).toBe(
      "1. restored 1\n2. restored 2",
    );
  });
});
