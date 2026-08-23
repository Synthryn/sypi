import { describe, expect, it } from "vitest";

import { TextInputController } from "../src/index.ts";
import { TextInputHistory, textHistoryState } from "../src/text-input-history.ts";
import { textInputViewport } from "../src/text-input-viewport.ts";

function command(controller: TextInputController, commandId: string, text?: string): void {
  const result = controller.dispatch({
    kind: "command",
    commandId,
    ...(text === undefined ? {} : { text }),
  });
  if (!result.ok) throw new Error(result.error.code);
}

function historyState(value: string) {
  return textHistoryState(
    value,
    value.length,
    value.length,
    false,
    textInputViewport({ width: 1, height: 1 }),
  );
}

describe("TextInputController history focus state", () => {
  it("restores focus through undo and redo", () => {
    const controller = new TextInputController({ value: "draft" });

    command(controller, "input.insert", "!");
    expect(controller.snapshot).toMatchObject({ value: "draft!", focused: true });

    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({ value: "draft", focused: false });

    command(controller, "input.redo");
    expect(controller.snapshot).toMatchObject({ value: "draft!", focused: true });
  });

  it("restores the pre-composition focus state when cancelled", () => {
    const controller = new TextInputController({ value: "draft" });

    expect(controller.startComposition()).toMatchObject({ ok: true, value: { focused: true } });
    expect(controller.cancelComposition()).toMatchObject({ ok: true, value: { focused: false } });
  });

  it("keeps composition focus state in the undo unit", () => {
    const controller = new TextInputController({ value: "draft" });

    expect(controller.startComposition()).toMatchObject({ ok: true });
    expect(controller.updateComposition("再入力")).toMatchObject({ ok: true });
    expect(controller.endComposition()).toMatchObject({ ok: true, value: { focused: true } });

    command(controller, "input.undo");
    expect(controller.snapshot).toMatchObject({ value: "draft", focused: false });
    command(controller, "input.redo");
    expect(controller.snapshot).toMatchObject({ value: "draft再入力", focused: true });
  });

  it("restores grapheme selection and the manually scrolled viewport", () => {
    const controller = new TextInputController({
      value: "zero\none\ntwo\nthree",
      viewport: { width: 3, height: 2 },
    });

    expect(controller.setSelection(0, 4)).toMatchObject({ ok: true });
    expect(controller.scrollViewport(2, 1)).toMatchObject({ ok: true });
    expect(controller.paste("😀")).toMatchObject({ ok: true });
    expect(controller.snapshot).toMatchObject({ value: "😀\none\ntwo\nthree" });

    expect(controller.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
      ok: true,
    });
    expect(controller.snapshot).toMatchObject({
      value: "zero\none\ntwo\nthree",
      cursor: 4,
      selectionStart: 0,
      selectionEnd: 4,
      viewport: { topLine: 2, leftColumn: 1, width: 3, height: 2 },
    });

    expect(controller.dispatch({ kind: "command", commandId: "input.redo" })).toMatchObject({
      ok: true,
    });
    expect(controller.snapshot).toMatchObject({
      value: "😀\none\ntwo\nthree",
      cursor: 2,
      selectionStart: 2,
      selectionEnd: 2,
      viewport: { topLine: 0, leftColumn: 1, width: 3, height: 2 },
    });
  });

  it("restores the manually scrolled viewport when an IME preedit is cancelled", () => {
    const controller = new TextInputController({
      value: "zero\none\ntwo\nthree",
      viewport: { width: 3, height: 2 },
    });

    command(controller, "input.document-home");
    expect(controller.scrollViewport(2, 1)).toMatchObject({ ok: true });
    const beforeComposition = controller.snapshot.viewport;
    expect(controller.startComposition()).toMatchObject({ ok: true });
    expect(controller.snapshot.viewport.topLine).toBe(0);

    expect(controller.updateComposition("あ")).toMatchObject({ ok: true });
    expect(controller.cancelComposition()).toMatchObject({ ok: true });
    expect(controller.snapshot.viewport).toEqual(beforeComposition);
  });

  it("invalidates redo after a new paste or IME edit", () => {
    const controller = new TextInputController({ value: "draft" });

    expect(controller.setValue("first")).toMatchObject({ ok: true });
    expect(controller.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
      ok: true,
      value: { snapshot: { value: "draft" } },
    });
    expect(controller.paste("paste")).toMatchObject({ ok: true });
    expect(controller.snapshot).toMatchObject({ value: "draftpaste", canRedo: false });

    expect(controller.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
      ok: true,
    });
    expect(controller.startComposition()).toMatchObject({ ok: true });
    expect(controller.updateComposition("再入力")).toMatchObject({ ok: true });
    expect(controller.endComposition()).toMatchObject({ ok: true });
    expect(controller.snapshot.canRedo).toBe(false);
  });

  it("enforces independent history count and UTF-8 byte bounds", () => {
    const countBounded = new TextInputController({ maxHistory: 2 });
    for (const value of ["one", "two", "three", "four"]) {
      expect(countBounded.setValue(value)).toMatchObject({ ok: true });
    }
    let count = 0;
    while (countBounded.snapshot.canUndo) {
      expect(countBounded.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
        ok: true,
      });
      count += 1;
    }
    expect(count).toBe(2);

    const byteBounded = new TextInputController({ maxHistoryBytes: 3 });
    expect(byteBounded.setValue("😀")).toMatchObject({ ok: true });
    expect(byteBounded.setValue("next")).toMatchObject({ ok: true });
    expect(byteBounded.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
      ok: true,
      value: { changed: false, snapshot: { value: "next" } },
    });
    expect(byteBounded.snapshot.canUndo).toBe(false);
  });

  it("enforces the byte budget across undo and redo stacks", () => {
    const history = new TextInputHistory(4, 3);
    history.pushUndo(historyState("a"));
    history.pushUndo(historyState("bb"));

    const move = history.takeUndo(historyState("ccc"));
    expect(move?.state.value).toBe("bb");
    expect(history.bytes).toBe(3);
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(true);
  });

  it("rejects unbounded history settings and refuses commands after dispose", () => {
    expect(() => new TextInputController({ maxHistory: 0 })).toThrow(/maxHistory/);
    expect(() => new TextInputController({ maxHistory: 513 })).toThrow(/maxHistory/);
    expect(() => new TextInputController({ maxHistoryBytes: 0 })).toThrow(/maxHistoryBytes/);

    const controller = new TextInputController({ value: "draft" });
    expect(controller.setValue("changed")).toMatchObject({ ok: true });
    expect(controller.dispose()).toMatchObject({ ok: true });
    expect(controller.dispatch({ kind: "command", commandId: "input.undo" })).toMatchObject({
      ok: false,
      error: { code: "controller-disposed" },
    });
    expect(controller.dispatch({ kind: "command", commandId: "input.redo" })).toMatchObject({
      ok: false,
      error: { code: "controller-disposed" },
    });
    expect(controller.snapshot).toMatchObject({ value: "changed", canUndo: true });
  });
});
