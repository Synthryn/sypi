import { describe, expect, it } from "vitest";

import {
  EditorCommandRegistry,
  EditorCompletionController,
  EditorSearchController,
  EditorToolkit,
  TextInputController,
  findEditorMatches,
  type ControllerResult,
} from "../src/index.ts";

function requireSuccess<Value>(result: ControllerResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("editor search tools", () => {
  it("finds bounded literal matches with case and word options", () => {
    expect(
      findEditorMatches("one someone one_ One", {
        query: "one",
        wholeWord: true,
      }),
    ).toEqual({
      matches: [{ start: 0, end: 3 }],
      truncated: false,
    });
    expect(
      findEditorMatches("one someone one_ One", {
        query: "one",
        caseSensitive: false,
        wholeWord: true,
      }).matches,
    ).toHaveLength(2);
    expect(findEditorMatches("x x x", { query: "x", maxMatches: 2 })).toMatchObject({
      matches: [
        { start: 0, end: 1 },
        { start: 2, end: 3 },
      ],
      truncated: true,
    });
  });

  it("navigates matches and handles search commands", () => {
    const search = new EditorSearchController({ text: "a b a", query: "a" });

    expect(search.snapshot).toMatchObject({ activeIndex: 0 });
    expect(search.snapshot.matches).toHaveLength(2);
    expect(requireSuccess(search.dispatch({ kind: "keyboard", key: "Enter" }))).toMatchObject({
      commandId: "editor.search.next",
      snapshot: { activeIndex: 1 },
    });
    expect(requireSuccess(search.dispatch({ kind: "keyboard", key: "Enter" }))).toMatchObject({
      snapshot: { activeIndex: 0 },
    });
    expect(
      requireSuccess(search.dispatch({ kind: "command", commandId: "editor.search.toggle-case" })),
    ).toMatchObject({ snapshot: { caseSensitive: false } });
    expect(requireSuccess(search.dispatch({ kind: "keyboard", key: "Escape" }))).toMatchObject({
      snapshot: { query: "", matches: [], activeIndex: -1 },
    });
    expect(search.dispatch({ kind: "command", commandId: "editor.search.query" })).toMatchObject({
      ok: false,
      error: { operation: "editor.search.query" },
    });
  });

  it("replaces the active match through TextInputController history", () => {
    const input = new TextInputController({ value: "one one" });
    const search = new EditorSearchController({ text: input.snapshot.value, query: "one" });

    expect(search.replaceCurrent(input, "ONE")).toMatchObject({
      ok: true,
      value: { value: "ONE one" },
    });
    expect(search.snapshot).toMatchObject({
      matches: [{ start: 4, end: 7 }],
      activeIndex: 0,
      textLength: 7,
    });
    expect(input.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
      ok: true,
      value: { snapshot: { value: "one one", canUndo: false, canRedo: true } },
    });
  });

  it("replaces all matches as one history unit and rejects stale text", () => {
    const input = new TextInputController({ value: "a a a" });
    const search = new EditorSearchController({ text: input.snapshot.value, query: "a" });

    expect(search.replaceAll(input, "word")).toMatchObject({
      ok: true,
      value: { value: "word word word" },
    });
    expect(input.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
      ok: true,
      value: { snapshot: { value: "a a a", canUndo: false, canRedo: true } },
    });

    const stale = new TextInputController({ value: "a" });
    const staleSearch = new EditorSearchController({ text: stale.snapshot.value, query: "a" });
    expect(stale.setValue("different")).toMatchObject({ ok: true });
    expect(staleSearch.replaceAll(stale, "x")).toMatchObject({
      ok: false,
      error: {
        operation: "editor.search.replace-all",
        expected: ["search text matching the editor"],
      },
    });

    const truncatedInput = new TextInputController({ value: "a a a" });
    const truncatedSearch = new EditorSearchController({
      text: truncatedInput.snapshot.value,
      query: "a",
      maxMatches: 2,
    });
    expect(truncatedSearch.replaceAll(truncatedInput, "x")).toMatchObject({
      ok: false,
      error: {
        operation: "editor.search.replace-all",
        expected: ["a non-truncated search result"],
      },
    });
  });
});

describe("editor completion and command tools", () => {
  it("accepts a completion over an explicit range as one input edit", () => {
    const input = new TextInputController({ value: "pri" });
    const completion = new EditorCompletionController({
      items: [
        { id: "print", label: "print", insertText: "printf" },
        { id: "private", label: "private" },
        { id: "disabled", label: "disabled", disabled: true },
      ],
    });

    expect(completion.open()).toMatchObject({ ok: true, value: { open: true, activeIndex: 0 } });
    expect(completion.dispatch({ kind: "keyboard", key: "ArrowDown" })).toMatchObject({
      ok: true,
      value: { snapshot: { activeIndex: 1 } },
    });
    expect(completion.select(0)).toMatchObject({ ok: true });
    expect(completion.select(2)).toMatchObject({
      ok: false,
      error: { operation: "editor.completion.select" },
    });
    expect(completion.accept(input, { start: 0, end: 3 })).toMatchObject({
      ok: true,
      value: { value: "printf" },
    });
    expect(completion.snapshot.open).toBe(false);
    expect(input.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
      ok: true,
      value: { snapshot: { value: "pri" } },
    });
  });

  it("keeps completion items bounded and skips disabled candidates", () => {
    const completion = new EditorCompletionController({
      items: [
        { id: "disabled", label: "disabled", disabled: true },
        { id: "one", label: "one" },
        { id: "two", label: "two" },
      ],
      loop: false,
    });
    expect(completion.snapshot.activeIndex).toBe(1);
    expect(completion.move(-1)).toMatchObject({ ok: true, value: { activeIndex: 1 } });
    expect(completion.move(1)).toMatchObject({ ok: true, value: { activeIndex: 2 } });
    expect(completion.move(1)).toMatchObject({ ok: true, value: { activeIndex: 2 } });
    expect(
      completion.setItems([
        { id: "one", label: "one" },
        { id: "one", label: "duplicate" },
      ]),
    ).toMatchObject({ ok: false, error: { operation: "editor.completion.set-items" } });
    expect(completion.snapshot.items).toHaveLength(3);
  });

  it("runs bounded command hooks and redacts thrown causes", () => {
    const input = new TextInputController({ value: "draft" });
    const commands = new EditorCommandRegistry({ maxCommands: 2 });
    expect(
      commands.register({
        id: "editor.upper",
        label: "Uppercase",
        handler: ({ controller }) => controller.setValue(controller.snapshot.value.toUpperCase()),
      }),
    ).toMatchObject({ ok: true, value: { id: "editor.upper" } });
    expect(
      commands.register({
        id: "editor.noop",
        label: "No-op",
        handler: () => undefined,
      }),
    ).toMatchObject({ ok: true });
    expect(
      commands.register({ id: "editor.extra", label: "Extra", handler: () => undefined }),
    ).toMatchObject({
      ok: false,
    });
    expect(commands.invoke("editor.upper", input)).toMatchObject({
      ok: true,
      value: { changed: true, snapshot: { value: "DRAFT" } },
    });
    expect(input.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
      ok: true,
      value: { snapshot: { value: "draft" } },
    });
    const throwing = new EditorCommandRegistry();
    expect(
      throwing.register({
        id: "editor.throw",
        label: "Throw",
        handler: () => {
          throw new Error("secret");
        },
      }),
    ).toMatchObject({ ok: true });
    expect(throwing.invoke("editor.throw", input)).toMatchObject({
      ok: false,
      error: { operation: "editor.command.invoke", received: ["Error:6"] },
    });
    expect(commands.unregister("editor.noop")).toEqual({ ok: true, value: true });
  });

  it("composes search, completion, and command hooks", () => {
    const toolkit = new EditorToolkit({
      search: new EditorSearchController({ text: "hello", query: "hello" }),
    });
    const input = new TextInputController({ value: "hello" });
    expect(toolkit.replaceCurrent(input, "hi")).toMatchObject({ ok: true, value: { value: "hi" } });
    expect(toolkit.completion.snapshot.kind).toBe("editor-completion");
    expect(toolkit.commands.definitions).toEqual([]);
  });
});
