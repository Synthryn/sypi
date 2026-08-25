/** Reusable prompt tests — state, board, and human command routes. */
import { Buffer } from "node:buffer";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ExtensionCommandContext,
  JsonObject,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type RenderContext,
  type RenderedRegion,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { cleanupActiveHarnesses, createHarness, type Harness } from "../../../../test/harness.ts";
import {
  BOARD_HINT,
  createPromptBoard,
  MAX_PROMPT_CONTENT_CHARS,
  MAX_PROMPTS,
  MAX_PROMPT_STATE_BYTES,
  PromptStore,
  PROMPT_STATE_VERSION,
  promptBoardLegend,
  promptsPath,
  registerPrompt,
} from "./src/prompts.ts";

const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

afterEach(cleanupActiveHarnesses);

function memoryIO(initial?: JsonObject) {
  let state = initial;
  return {
    io: {
      read: () => state,
      update: (mutate: (current: JsonObject | undefined) => JsonObject): JsonObject => {
        state = mutate(state);
        return state;
      },
    },
    readState: () => state,
  };
}

function testStore(): PromptStore {
  const { io } = memoryIO();
  let id = 0;
  let now = 100;
  return new PromptStore({ io, id: () => `prompt-${++id}`, now: () => ++now });
}

function commandContext(h: Harness, uiOverrides: Record<string, unknown>): ExtensionCommandContext {
  const base = h.ctx as unknown as Record<string, unknown>;
  return {
    ...base,
    ui: { ...(base["ui"] as Record<string, unknown>), ...uiOverrides },
  } as unknown as ExtensionCommandContext;
}

function pointerContext(regions: RenderedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        row: region.row + rowOffset,
        column: region.column + columnOffset,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      pointerContext(regions, rowOffset + rows, columnOffset + columns),
  };
}

describe("prompt store", () => {
  it("creates, updates by case-insensitive name, and removes", () => {
    const store = testStore();
    const created = store.upsert("Review", "check the diff");
    expect(created.prompt.id).toBe("prompt-1");
    expect(store.upsert("review", "check tests").replaced).toBe(true);
    expect(store.list()[0]).toMatchObject({ name: "Review", content: "check tests" });
    expect(store.remove("prompt-1")).toBe(true);
    expect(store.list()).toEqual([]);
  });

  it("uses a versioned state, rejects oversized content, and reports malformed input", () => {
    const state = memoryIO();
    const store = new PromptStore({ io: state.io, id: () => "prompt-1", now: () => 1 });
    store.upsert("One", "body");
    expect(state.readState()).toMatchObject({ version: PROMPT_STATE_VERSION });
    expect(() => store.upsert("Too big", "x".repeat(MAX_PROMPT_CONTENT_CHARS + 1))).toThrow(
      "scheduler: prompt content exceeds",
    );
    const broken = new PromptStore({ io: memoryIO({ version: 99, prompts: [] }).io });
    const notices: string[] = [];
    expect(broken.list((message) => notices.push(message))).toEqual([]);
    expect(notices[0]).toContain("scheduler: invalid prompt state file");
    expect(PROMPT_STATE_VERSION).toBe(1);
  });

  it("normalizes line endings while preserving intentional surrounding whitespace", () => {
    const store = testStore();
    const saved = store.upsert("Spacing", "  first\r\nsecond  \r").prompt;
    expect(saved.content).toBe("  first\nsecond  \n");
    expect(store.updateContent(saved.id, "\tupdated\r\n\n")).toMatchObject({
      content: "\tupdated\n\n",
    });
    expect(() => store.upsert("Blank", " \r\n\t ")).toThrow(
      "scheduler: prompt content cannot be empty",
    );
  });

  it.each(["unsafe\u001b[31m", "bidi\u202ereview", "zero\u200bwidth"])(
    "rejects terminal-unsafe prompt name %j",
    (name) => {
      expect(() => testStore().upsert(name, "body")).toThrow(
        "scheduler: prompt name cannot contain terminal control characters",
      );
    },
  );

  it("enforces configurable count and serialized-byte limits at their boundaries", () => {
    const countState = memoryIO();
    let countId = 0;
    const countStore = new PromptStore({
      io: countState.io,
      id: () => `count-${++countId}`,
      now: () => countId,
      maxPrompts: 2,
    });
    countStore.upsert("One", "body");
    countStore.upsert("Two", "body");
    expect(countStore.list()).toHaveLength(2);
    expect(() => countStore.upsert("Three", "body")).toThrow(
      "scheduler: saved prompt count exceeds 2",
    );

    const sizeState = memoryIO();
    const seed = new PromptStore({ io: sizeState.io, id: () => "one", now: () => 1 });
    seed.upsert("One", "body");
    const exactBytes = Buffer.byteLength(JSON.stringify(sizeState.readState()), "utf8");
    const bounded = new PromptStore({
      io: sizeState.io,
      id: () => "two",
      now: () => 2,
      maxSerializedBytes: exactBytes,
    });
    expect(bounded.list()).toHaveLength(1);
    expect(() => bounded.upsert("Two", "body")).toThrow(
      `scheduler: saved prompt state exceeds ${exactBytes} bytes`,
    );
    expect(() => new PromptStore({ maxPrompts: MAX_PROMPTS + 1 })).toThrow(
      `scheduler: prompt count limit must be between 1 and ${MAX_PROMPTS}`,
    );
    expect(() => new PromptStore({ maxSerializedBytes: MAX_PROMPT_STATE_BYTES + 1 })).toThrow(
      `scheduler: prompt state size limit must be between 1 and ${MAX_PROMPT_STATE_BYTES}`,
    );
  });

  it("keeps prompt state under the product scheduler domain", () => {
    const h = createHarness();
    expect(promptsPath()).toBe(`${h.home}/scheduler/prompts.json`);
  });
});

describe("/prompt command", () => {
  it("adds through the editor and pastes by name", async () => {
    const h = createHarness();
    const store = testStore();
    await h.load((api) => registerPrompt(api, store));
    let pasted = "";
    const ctx = commandContext(h, {
      editor: async () => "review the diff",
      pasteToEditor: (text: string) => {
        pasted = text;
      },
    });
    await h.commands.get("prompt")?.handler("add Review", ctx);
    await h.commands.get("prompt")?.handler("use Review", ctx);
    expect(pasted).toBe("review the diff");
    await h.runCommand("prompt", "");
    expect(h.boardFrames.at(-1)?.title).toBe("prompts");
  });

  it("prints saved content instead of touching the composer without a UI", async () => {
    const h = createHarness();
    const store = testStore();
    store.upsert("Review", "review the diff\nkeep notes");
    await h.load((api) => registerPrompt(api, store));
    h.hasUI = false;
    await h.runCommand("prompt", "use Review");
    expect(h.notifications.at(-1)).toEqual({
      message: "scheduler: prompt Review\nreview the diff\nkeep notes",
      level: "info",
    });
  });
});

describe("prompt board", () => {
  it("renders an actionable empty state and maps edit/delete", () => {
    const addActions: Array<{ readonly kind: string } | undefined> = [];
    const empty = createPromptBoard([], FAKE_LIST_THEME, (action) => addActions.push(action), true);
    expect(empty.render(80).join("\n")).toContain("scheduler: no saved prompts");
    empty.handleInput?.("a");
    expect(addActions).toEqual([{ kind: "add" }]);

    const prompt = testStore().upsert("Review", "check the diff").prompt;
    const actions: Array<{ readonly kind: string; readonly id?: string } | undefined> = [];
    const board = createPromptBoard([prompt], FAKE_LIST_THEME, (action) => actions.push(action));
    expect(board.render(80).at(-1)).toBe(BOARD_HINT);
    board.handleInput?.("e");
    board.handleInput?.("d");
    expect(actions).toEqual([
      { kind: "edit", id: prompt.id },
      { kind: "delete", id: prompt.id },
    ]);
  });

  it("keeps an actionable empty state and bounded lines at 20 columns", () => {
    const regions: RenderedRegion[] = [];
    const board = createPromptBoard([], FAKE_LIST_THEME, () => {}, true);
    const lines = board.render(20, pointerContext(regions));
    expect(lines[0]).toBe("scheduler: empty");
    expect(lines).toContain("→ add prompt");
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(regions.map((region) => region.id)).toEqual([
      "action-select-item-0",
      "action-select-item-1",
      "action-select-item-2",
      "action-select-item-3",
    ]);
  });

  it("gives use, add, edit, delete, and close equivalent pointer actions", () => {
    const store = testStore();
    const first = store.upsert("Review", "check the diff").prompt;
    const second = store.upsert("Tests", "run tests").prompt;
    const actions: Array<{ readonly kind: string; readonly id?: string } | undefined> = [];
    const regions: RenderedRegion[] = [];
    const board = createPromptBoard(
      [first, second],
      FAKE_LIST_THEME,
      (action) => actions.push(action),
      true,
    );
    board.render(80, pointerContext(regions));
    expect(board.inputLayer?.pointerPolicy).toBe("full");
    expect(board.cancelClaim?.isActive()).toBe(true);

    regions
      .find((region) => region.id === "prompt-select-item-0")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    regions
      .find((region) => region.id === "prompt-select-item-1")
      ?.handlePointer({
        kind: "hover",
        column: 0,
        row: 1,
      });
    regions
      .find((region) => region.id === "action-select-item-1")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 3,
      });
    regions
      .find((region) => region.id === "action-select-item-2")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 4,
      });
    regions
      .find((region) => region.id === "action-select-item-0")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 2,
      });
    regions
      .find((region) => region.id === "action-select-item-3")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 5,
      });
    expect(actions).toEqual([
      { kind: "use", id: first.id },
      { kind: "edit", id: second.id },
      { kind: "delete", id: second.id },
      { kind: "add" },
      undefined,
    ]);
    for (const key of ["up/down", "enter", "a add", "e edit", "d delete", "q/esc"]) {
      expect(BOARD_HINT).toContain(key);
    }
  });

  it("closes once on the explicit q shortcut", () => {
    const actions: Array<{ readonly kind: string } | undefined> = [];
    const board = createPromptBoard([], FAKE_LIST_THEME, (action) => actions.push(action), true);
    board.handleInput?.("q");
    expect(actions).toEqual([undefined]);
  });

  it("focuses shared action rows and keeps a responsive way out", () => {
    const prompt = testStore().upsert("Review", "check the diff").prompt;
    const actions: Array<{ readonly kind: string } | undefined> = [];
    const board = createPromptBoard(
      [prompt],
      FAKE_LIST_THEME,
      (action) => actions.push(action),
      true,
    );
    board.handleInput?.("\t");
    board.handleInput?.("\r");
    expect(actions).toEqual([{ kind: "add" }]);
    const narrowLegend = promptBoardLegend(20);
    expect(narrowLegend.join(" ")).toContain("q/esc");
    expect(narrowLegend.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });
});
