/** Reusable prompt tests — state, board, and human command routes. */
import { describe, expect, it } from "vitest";
import type {
  ExtensionCommandContext,
  JsonObject,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { SelectListTheme } from "@synthryn/sypi-tui";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import {
  BOARD_HINT,
  createPromptBoard,
  MAX_PROMPT_CONTENT_CHARS,
  PromptStore,
  PROMPT_STATE_VERSION,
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

  it("closes once on the explicit q shortcut", () => {
    const actions: Array<{ readonly kind: string } | undefined> = [];
    const board = createPromptBoard([], FAKE_LIST_THEME, (action) => actions.push(action), true);
    board.handleInput?.("q");
    expect(actions).toEqual([undefined]);
  });
});
