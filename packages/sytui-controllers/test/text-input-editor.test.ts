import { describe, expect, it } from "vitest";

import { TextInputController, type ControllerInput } from "../src/index.ts";

function dispatch(controller: TextInputController, input: ControllerInput): void {
  const result = controller.dispatch(input);
  if (!result.ok) throw new Error(result.error.code);
}

function command(controller: TextInputController, commandId: string, text?: string): void {
  dispatch(controller, { kind: "command", commandId, ...(text === undefined ? {} : { text }) });
}

function key(
  controller: TextInputController,
  keyValue: string,
  modifiers: readonly ("alt" | "control" | "meta" | "shift")[] = [],
): void {
  dispatch(controller, { kind: "keyboard", key: keyValue, modifiers });
}

describe("TextInputController editor movement and history", () => {
  it("keeps a preferred grapheme column while moving vertically", () => {
    const controller = new TextInputController({ value: "a😀b\nx\n12345" });

    command(controller, "input.document-end");
    key(controller, "ArrowUp");
    expect(controller.snapshot.cursor).toBe("a😀b\nx".length);
    key(controller, "ArrowUp");
    expect(controller.snapshot.cursor).toBe("a😀b".length);
    key(controller, "ArrowDown");
    expect(controller.snapshot.cursor).toBe("a😀b\nx".length);
    key(controller, "ArrowDown");
    expect(controller.snapshot.cursor).toBe("a😀b\nx\n12345".length);
  });

  it("treats terminal hard-break forms as logical lines", () => {
    const value = "one\r\ntwo\rthree\u2028four\u0085five";
    const controller = new TextInputController({ value });

    command(controller, "input.document-home");
    key(controller, "ArrowDown");
    expect(controller.snapshot.cursor).toBe(5);
    key(controller, "ArrowDown");
    expect(controller.snapshot.cursor).toBe(9);
    key(controller, "ArrowDown");
    expect(controller.snapshot.cursor).toBe(15);
    key(controller, "ArrowDown");
    expect(controller.snapshot.cursor).toBe(20);

    command(controller, "input.line-end");
    expect(controller.snapshot.cursor).toBe(24);
    command(controller, "input.line-home");
    expect(controller.snapshot.cursor).toBe(20);
  });

  it("supports line and document movement with platform modifier arrows", () => {
    const controller = new TextInputController({ value: "first\nsecond" });

    command(controller, "input.document-end");
    key(controller, "ArrowLeft", ["meta"]);
    expect(controller.snapshot.cursor).toBe("first\n".length);
    key(controller, "ArrowUp", ["meta"]);
    expect(controller.snapshot.cursor).toBe(0);
    key(controller, "ArrowDown", ["meta"]);
    expect(controller.snapshot.cursor).toBe(controller.snapshot.value.length);
    key(controller, "ArrowLeft", ["meta", "shift"]);
    expect(controller.snapshot).toMatchObject({
      cursor: "first\n".length,
      selectionStart: "first\n".length,
      selectionEnd: controller.snapshot.value.length,
    });
  });

  it("moves and deletes by words without splitting Unicode text", () => {
    const controller = new TextInputController({ value: "one, two 😀three" });

    command(controller, "input.document-home");
    key(controller, "ArrowRight", ["alt"]);
    expect(controller.snapshot.cursor).toBe(3);
    key(controller, "ArrowRight", ["alt"]);
    expect(controller.snapshot.cursor).toBe(4);
    key(controller, "ArrowRight", ["alt"]);
    expect(controller.snapshot.cursor).toBe(8);

    command(controller, "input.document-end");
    command(controller, "input.delete-word-backward");
    expect(controller.snapshot.value).toBe("one, two 😀");
    expect(controller.snapshot.cursor).toBe("one, two 😀".length);
  });

  it("preserves word boundaries when cached segments contain combining punctuation", () => {
    const value = "e\u0301_😀";
    const controller = new TextInputController({ value });

    command(controller, "input.document-home");
    key(controller, "ArrowRight");
    key(controller, "ArrowRight", ["alt"]);
    expect(controller.snapshot.cursor).toBe(value.length);

    command(controller, "input.document-end");
    key(controller, "ArrowLeft");
    key(controller, "ArrowLeft", ["alt"]);
    expect(controller.snapshot.cursor).toBe(0);
  });

  it("extends grapheme selections and replaces them with one undo unit", () => {
    const controller = new TextInputController({ value: "A😀B" });

    command(controller, "input.document-home");
    key(controller, "ArrowRight", ["shift"]);
    key(controller, "ArrowRight", ["shift"]);
    expect(controller.snapshot).toMatchObject({
      cursor: "A😀".length,
      selectionStart: 0,
      selectionEnd: "A😀".length,
    });

    command(controller, "input.insert", "x");
    expect(controller.snapshot).toMatchObject({
      value: "xB",
      cursor: 1,
      selectionStart: 1,
      selectionEnd: 1,
    });
    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({
      value: "A😀B",
      cursor: "A😀".length,
      selectionStart: 0,
      selectionEnd: "A😀".length,
    });
    command(controller, "input.redo");
    expect(controller.snapshot).toMatchObject({ value: "xB", cursor: 1 });
  });

  it("keeps the caret visible in a bounded logical viewport", () => {
    const controller = new TextInputController({
      value: "one\ntwo\nthree\nfour",
      viewport: { width: 3, height: 2 },
    });

    expect(controller.snapshot).toMatchObject({
      caret: { line: 3, column: 4 },
      viewport: { topLine: 2, leftColumn: 2, width: 3, height: 2 },
    });
    command(controller, "input.document-home");
    expect(controller.snapshot.viewport).toMatchObject({ topLine: 0, leftColumn: 0 });

    expect(controller.scrollViewport(1, 1)).toMatchObject({ ok: true });
    expect(controller.snapshot.viewport).toMatchObject({ topLine: 1, leftColumn: 1 });
    expect(controller.resizeViewport(0, 2)).toMatchObject({
      ok: false,
      error: { operation: "input.resize-viewport" },
    });
    command(controller, "input.right");
    expect(controller.snapshot.viewport).toMatchObject({ topLine: 0, leftColumn: 1 });
    expect(controller.resizeViewport(8, 4)).toMatchObject({ ok: true });
    expect(controller.snapshot.viewport).toMatchObject({ width: 8, height: 4 });
  });

  it("reveals a wide grapheme caret within the terminal-cell viewport", () => {
    const controller = new TextInputController({
      value: "界界界界",
      viewport: { width: 4, height: 1 },
    });

    expect(controller.snapshot).toMatchObject({
      caret: { line: 0, column: 4 },
      viewport: { leftColumn: 3, topLine: 0, width: 4, height: 1 },
    });
  });

  it("routes paste as one history unit and exposes undo/redo capabilities", () => {
    const controller = new TextInputController({ value: "draft" });
    command(controller, "input.document-home");
    const pasted = controller.dispatch({
      kind: "command",
      commandId: "input.paste",
      text: "A\nB",
    });

    expect(pasted).toMatchObject({ ok: true, value: { commandId: "input.paste", changed: true } });
    expect(controller.snapshot).toMatchObject({
      value: "A\nBdraft",
      canUndo: true,
      canRedo: false,
    });
    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({ value: "draft", canUndo: false, canRedo: true });
    command(controller, "input.redo");
    expect(controller.snapshot).toMatchObject({
      value: "A\nBdraft",
      canUndo: true,
      canRedo: false,
    });
  });

  it("exposes selected graphemes for a framework-neutral copy adapter", () => {
    const controller = new TextInputController({ value: "A😀B" });
    expect(controller.setSelection(1, "A😀".length)).toMatchObject({ ok: true });
    expect(controller.snapshot.selectedText).toBe("😀");
    expect(controller.copy()).toEqual({ ok: true, value: "😀" });

    const rejected = controller.cut(() => false);
    expect(rejected).toMatchObject({ ok: true, value: { value: "A😀B" } });
    expect(controller.snapshot).toMatchObject({ value: "A😀B", selectedText: "😀" });
    expect(
      controller.cut(() => {
        throw new Error("clipboard unavailable");
      }),
    ).toMatchObject({
      ok: false,
      error: { operation: "input.cut" },
    });

    let written = "";
    const accepted = controller.cut((text) => {
      written = text;
      return true;
    });
    expect(written).toBe("😀");
    expect(accepted).toMatchObject({ ok: true, value: { value: "AB" } });
    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({ value: "A😀B", selectedText: "😀" });

    expect(
      controller.dispatch({ kind: "keyboard", key: "x", modifiers: ["control"] }),
    ).toMatchObject({ ok: false, error: { operation: "input.keyboard" } });
    expect(controller.snapshot).toMatchObject({ value: "A😀B", selectedText: "😀" });
    expect(controller.dispatch({ kind: "command", commandId: "input.cut" })).toMatchObject({
      ok: false,
      error: { operation: "input.command" },
    });
  });

  it("does not invoke a cut writer when there is no selection", () => {
    const controller = new TextInputController({ value: "unchanged" });
    let writes = 0;

    expect(
      controller.cut(() => {
        writes += 1;
        return true;
      }),
    ).toMatchObject({ ok: true, value: { value: "unchanged", selectedText: "" } });
    expect(writes).toBe(0);
  });

  it("keeps native final composition errors on the end command", () => {
    const controller = new TextInputController({ maxLength: 2 });

    expect(controller.endComposition("too long")).toMatchObject({
      ok: false,
      error: { operation: "input.composition-end", expected: ["text within maxLength"] },
    });
    expect(controller.snapshot).toMatchObject({ value: "", composition: null });
  });

  it("preserves native preedit selection metadata through every phase", () => {
    const controller = new TextInputController({ value: "base" });
    expect(controller.startComposition("かな", 2, 1, 2)).toMatchObject({
      ok: true,
      value: { composition: { text: "かな", cursor: 6, selectionStart: 1, selectionEnd: 2 } },
    });
    expect(controller.updateComposition("漢字", 2, 0, 1)).toMatchObject({
      ok: true,
      value: { composition: { text: "漢字", cursor: 6, selectionStart: 0, selectionEnd: 1 } },
    });
    expect(controller.endComposition()).toMatchObject({
      ok: true,
      value: { composition: null, value: "base漢字" },
    });
  });

  it("accepts a standalone preedit update and cancels composition on blur", () => {
    const controller = new TextInputController({ value: "base" });
    expect(controller.updateComposition("候補", 2, 1, 2)).toMatchObject({
      ok: true,
      value: { composition: { text: "候補", selectionStart: 1, selectionEnd: 2 } },
    });
    expect(controller.snapshot.value).toBe("base候補");
    expect(controller.dispatch({ kind: "command", commandId: "input.blur" })).toMatchObject({
      ok: true,
      value: { snapshot: { focused: false, composition: null, value: "base" } },
    });
  });

  it("reports native final composition cursor errors on the end command", () => {
    const controller = new TextInputController();

    expect(controller.endComposition("A😀", 2)).toMatchObject({
      ok: false,
      error: { operation: "input.composition-end" },
    });
    expect(controller.snapshot).toMatchObject({ value: "", composition: null });
  });

  it("keeps composition previews reversible without leaking private base state", () => {
    const controller = new TextInputController({ value: "hello" });
    command(controller, "input.document-home");
    command(controller, "input.composition-start");
    command(controller, "input.composition-update", "あ");
    expect(controller.snapshot).toMatchObject({
      value: "あhello",
      composition: { start: 0, end: "あ".length, text: "あ" },
    });
    expect(controller.snapshot.composition).not.toHaveProperty("baseValue");

    const blocked = controller.dispatch({ kind: "command", commandId: "input.insert", text: "x" });
    expect(blocked).toMatchObject({ ok: false, error: { operation: "input.dispatch" } });
    command(controller, "input.composition-update", "あい");
    command(controller, "input.composition-end");
    expect(controller.snapshot).toMatchObject({
      value: "あいhello",
      composition: null,
      canUndo: true,
    });
    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({ value: "hello", canUndo: false });

    command(controller, "input.composition-start");
    command(controller, "input.composition-update", "再入力");
    command(controller, "input.composition-cancel");
    expect(controller.snapshot).toMatchObject({
      value: "hello",
      composition: null,
      canUndo: false,
    });
  });

  it("keeps an IME preedit caret at a grapheme boundary", () => {
    const controller = new TextInputController({ value: "A😀B" });
    expect(controller.setSelection(1, "A😀".length)).toMatchObject({ ok: true });
    expect(controller.startComposition()).toMatchObject({ ok: true });

    expect(controller.updateComposition("x😀y", 2)).toMatchObject({
      ok: false,
      error: { operation: "input.composition-update" },
    });
    expect(controller.snapshot).toMatchObject({
      value: "A😀B",
      composition: { start: 1, end: "A😀".length, text: "", cursor: "A😀".length },
    });

    expect(
      controller.dispatch({
        kind: "command",
        commandId: "input.composition-update",
        text: "x😀y",
        compositionCursor: 3,
      }),
    ).toMatchObject({
      ok: true,
      value: {
        snapshot: {
          value: "Ax😀yB",
          cursor: 4,
          composition: { start: 1, end: 5, cursor: 4 },
        },
      },
    });

    expect(controller.endComposition()).toMatchObject({ ok: true, value: { composition: null } });
    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({
      value: "A😀B",
      cursor: "A😀".length,
      selectionStart: 1,
      selectionEnd: "A😀".length,
    });
  });

  it("accepts an initial IME preedit through the explicit hook", () => {
    const controller = new TextInputController({ value: "draft" });
    expect(controller.setSelection(0, 5)).toMatchObject({ ok: true });

    expect(controller.startComposition("再入力", 3)).toMatchObject({
      ok: true,
      value: {
        value: "再入力",
        cursor: 3,
        composition: { start: 0, end: 3, text: "再入力", cursor: 3 },
      },
    });
    expect(controller.cancelComposition()).toMatchObject({
      ok: true,
      value: { value: "draft", composition: null },
    });
  });

  it("accepts a final IME commit payload when no trailing update arrived", () => {
    const controller = new TextInputController({ value: "draft" });
    command(controller, "input.document-home");
    command(controller, "input.composition-start");

    expect(
      controller.dispatch({
        kind: "command",
        commandId: "input.composition-end",
        text: "再入力",
        compositionCursor: 3,
      }),
    ).toMatchObject({
      ok: true,
      value: {
        snapshot: {
          value: "再入力draft",
          cursor: 3,
          composition: null,
          canUndo: true,
        },
      },
    });

    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({ value: "draft", cursor: 0 });
  });

  it("accepts a native final IME commit without a separate composition start", () => {
    const controller = new TextInputController({ value: "draft" });
    command(controller, "input.document-home");

    expect(
      controller.dispatch({
        kind: "command",
        commandId: "input.composition-end",
        text: "再入力",
        compositionCursor: 3,
      }),
    ).toMatchObject({
      ok: true,
      value: {
        snapshot: {
          value: "再入力draft",
          cursor: 3,
          composition: null,
          canUndo: true,
        },
      },
    });

    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({ value: "draft", cursor: 0 });
  });

  it("publishes a standalone native IME commit without exposing a transient preedit", () => {
    const controller = new TextInputController({ value: "draft" });
    command(controller, "input.document-home");
    const published: TextInputController["snapshot"][] = [];
    controller.subscribe((snapshot) => published.push(snapshot));

    const beforeRevision = controller.snapshot.revision;
    expect(controller.endComposition("日本", 2)).toMatchObject({
      ok: true,
      value: {
        value: "日本draft",
        cursor: 2,
        composition: null,
        canUndo: true,
      },
    });

    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      value: "日本draft",
      composition: null,
      revision: beforeRevision + 1n,
    });
    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({ value: "draft", cursor: 0 });
  });

  it("replaces a selection and keeps native final composition undoable", () => {
    const controller = new TextInputController({ value: "A😀B" });
    expect(controller.setSelection(1, "A😀".length)).toMatchObject({ ok: true });

    expect(
      controller.dispatch({
        kind: "command",
        commandId: "input.composition-end",
        text: "日",
        compositionCursor: 1,
      }),
    ).toMatchObject({
      ok: true,
      value: {
        snapshot: {
          value: "A日B",
          cursor: 2,
          selectionStart: 2,
          selectionEnd: 2,
          composition: null,
          canUndo: true,
        },
      },
    });

    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({
      value: "A😀B",
      cursor: "A😀".length,
      selectionStart: 1,
      selectionEnd: "A😀".length,
      selectedText: "😀",
      canUndo: false,
      canRedo: true,
    });
  });

  it("accepts an explicit final IME commit without a separate composition start", () => {
    const controller = new TextInputController({ value: "draft" });
    expect(controller.setSelection(0, 0)).toMatchObject({ ok: true });

    expect(controller.endComposition("再入力", 3)).toMatchObject({
      ok: true,
      value: {
        value: "再入力draft",
        cursor: 3,
        composition: null,
        canUndo: true,
      },
    });

    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({ value: "draft", cursor: 0 });
  });

  it("supports explicit line selection aliases", () => {
    const controller = new TextInputController({ value: "first\nsecond" });
    command(controller, "input.document-home");
    command(controller, "input.select-line-end");
    expect(controller.snapshot).toMatchObject({
      selectionStart: 0,
      selectionEnd: "first".length,
    });
  });

  it("does not publish a revision for no-op editing commands", () => {
    const controller = new TextInputController({ value: "done" });
    command(controller, "input.focus");
    const initial = controller.snapshot;

    expect(controller.dispatch({ kind: "keyboard", key: "ArrowRight" })).toMatchObject({
      ok: true,
      value: { changed: false },
    });
    expect(controller.snapshot).toBe(initial);

    command(controller, "input.select-all");
    const selected = controller.snapshot;
    expect(controller.dispatch({ kind: "command", commandId: "input.select-all" })).toMatchObject({
      ok: true,
      value: { changed: false },
    });
    expect(controller.snapshot).toBe(selected);

    command(controller, "input.clear-selection");
    const cleared = controller.snapshot;
    expect(
      controller.dispatch({ kind: "command", commandId: "input.clear-selection" }),
    ).toMatchObject({
      ok: true,
      value: { changed: false },
    });
    expect(controller.snapshot).toBe(cleared);
  });

  it("does not split a CRLF grapheme at a line deletion boundary", () => {
    const controller = new TextInputController({ value: "a\r\nb" });
    command(controller, "input.document-home");
    command(controller, "input.delete-line-forward");

    expect(controller.snapshot.value).toBe("\r\nb");
    expect(controller.snapshot.cursor).toBe(0);

    command(controller, "input.delete-forward");
    expect(controller.snapshot.value).toBe("b");
  });

  it("keeps line-end before a CRLF separator", () => {
    const controller = new TextInputController({ value: "first\r\nsecond" });

    command(controller, "input.document-home");
    command(controller, "input.line-end");
    expect(controller.snapshot.cursor).toBe("first".length);

    command(controller, "input.line-home");
    expect(controller.snapshot.cursor).toBe(0);
  });

  it("exposes grapheme-safe programmatic selection and cursor movement", () => {
    const controller = new TextInputController({ value: "A😀B\nxy" });

    expect(controller.setSelection(1, "A😀".length)).toMatchObject({
      ok: true,
      value: {
        cursor: "A😀".length,
        selectionStart: 1,
        selectionEnd: "A😀".length,
      },
    });
    command(controller, "input.left");
    expect(controller.snapshot).toMatchObject({
      cursor: 1,
      selectionStart: 1,
      selectionEnd: 1,
    });
    expect(controller.setSelection(2, 2)).toMatchObject({
      ok: false,
      error: { operation: "input.set-selection" },
    });
    expect(controller.setSelection(-1, 0)).toMatchObject({
      ok: false,
      error: { operation: "input.set-selection" },
    });
  });

  it("provides explicit paste and composition hooks with one undo unit", () => {
    const controller = new TextInputController({ value: "draft" });
    expect(controller.setSelection(0, 0)).toMatchObject({ ok: true });

    expect(controller.paste("A\nB")).toMatchObject({ ok: true, value: { value: "A\nBdraft" } });
    command(controller, "input.undo");
    expect(controller.snapshot.value).toBe("draft");
    command(controller, "input.redo");
    expect(controller.snapshot.value).toBe("A\nBdraft");

    expect(controller.startComposition()).toMatchObject({ ok: true });
    expect(controller.updateComposition("あ")).toMatchObject({
      ok: true,
      value: {
        composition: { start: "A\nB".length, end: "A\nBあ".length, text: "あ" },
      },
    });
    expect(controller.paste("x")).toMatchObject({
      ok: false,
      error: { operation: "input.paste" },
    });
    expect(controller.endComposition()).toMatchObject({ ok: true, value: { composition: null } });
    command(controller, "input.undo");
    expect(controller.snapshot.value).toBe("A\nBdraft");
  });

  it("keeps undo history bounded when edits exceed the history limit", () => {
    const controller = new TextInputController({ maxLength: 2_048 });

    for (let index = 0; index < 600; index += 1) {
      expect(controller.setValue(String(index))).toMatchObject({ ok: true });
    }

    let undoCount = 0;
    while (controller.snapshot.canUndo) {
      command(controller, "input.undo");
      undoCount += 1;
    }
    expect(undoCount).toBe(512);
    expect(controller.snapshot.value).toBe("87");
    expect(controller.snapshot.canRedo).toBe(true);
  });
});
