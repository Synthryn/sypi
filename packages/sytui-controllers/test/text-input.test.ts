import { describe, expect, it } from "vitest";

import {
  TextInputController,
  type ControllerDispatch,
  type ControllerInput,
  type TextInputSnapshot,
} from "../src/index.ts";

function dispatch(
  controller: TextInputController,
  input: ControllerInput,
): ControllerDispatch<TextInputSnapshot> {
  const result = controller.dispatch(input);
  if (!result.ok) throw new Error(`unexpected controller failure: ${result.error.code}`);
  return result.value;
}

function key(controller: TextInputController, value: string): void {
  dispatch(controller, { kind: "keyboard", key: value });
}

function insert(controller: TextInputController, text: string): void {
  dispatch(controller, { kind: "command", commandId: "input.insert", text });
}

describe("TextInputController Unicode editing", () => {
  it("moves across complete grapheme clusters and exposes renderer caret state", () => {
    const family = "👨‍👩‍👧‍👦";
    const combining = "e\u0301";
    const value = `A😀${family}${combining}中Z`;
    const controller = new TextInputController({ value });

    expect(controller.snapshot.cursorState).toEqual({
      offset: value.length,
      graphemeIndex: 6,
      graphemeCount: 6,
      atStart: false,
      atEnd: true,
    });

    key(controller, "ArrowLeft");
    expect(controller.snapshot.cursor).toBe(value.slice(0, -1).length);
    key(controller, "ArrowLeft");
    expect(controller.snapshot.cursor).toBe(`A😀${family}`.length + combining.length);
    key(controller, "ArrowLeft");
    expect(controller.snapshot.cursor).toBe(`A😀${family}`.length);
    key(controller, "ArrowLeft");
    expect(controller.snapshot.cursor).toBe("A😀".length);
    key(controller, "ArrowLeft");
    expect(controller.snapshot.cursor).toBe(1);
    key(controller, "ArrowLeft");
    expect(controller.snapshot.cursorState).toMatchObject({
      offset: 0,
      graphemeIndex: 0,
      atStart: true,
      atEnd: false,
    });
    key(controller, "ArrowRight");
    expect(controller.snapshot.cursorState).toMatchObject({ offset: 1, graphemeIndex: 1 });
    expect(Object.isFrozen(controller.snapshot.cursorState)).toBe(true);
  });

  it("deletes emoji, ZWJ sequences, combining marks, and CJK atomically", () => {
    const family = "👨‍👩‍👧‍👦";
    const controller = new TextInputController({ value: `A😀${family}e\u0301中` });

    key(controller, "ArrowLeft");
    key(controller, "ArrowLeft");
    dispatch(controller, { kind: "keyboard", key: "Backspace" });
    expect(controller.snapshot.value).toBe("A😀e\u0301中");
    expect(controller.snapshot.cursor).toBe("A😀".length);

    key(controller, "Home");
    dispatch(controller, { kind: "keyboard", key: "Delete" });
    expect(controller.snapshot.value).toBe("😀e\u0301中");
    dispatch(controller, { kind: "keyboard", key: "Delete" });
    expect(controller.snapshot.value).toBe("e\u0301中");
    dispatch(controller, { kind: "keyboard", key: "Delete" });
    expect(controller.snapshot.value).toBe("中");
    dispatch(controller, { kind: "keyboard", key: "Delete" });
    expect(controller.snapshot.value).toBe("");
    expect(controller.snapshot.cursorState).toMatchObject({
      offset: 0,
      graphemeIndex: 0,
      graphemeCount: 0,
      atStart: true,
      atEnd: true,
    });
  });

  it("treats paste as one bounded insertion without splitting its caret", () => {
    const family = "👨‍👩‍👧‍👦";
    const pasted = `A${family}e\u0301中`;
    const controller = new TextInputController({ maxLength: pasted.length });

    insert(controller, pasted);
    expect(controller.snapshot.value).toBe(pasted);
    expect(controller.snapshot.cursorState).toMatchObject({
      offset: pasted.length,
      graphemeIndex: 4,
      graphemeCount: 4,
      atEnd: true,
    });

    const capped = new TextInputController({ value: "ok", maxLength: 4 });
    const rejected = capped.dispatch({
      kind: "command",
      commandId: "input.insert",
      text: "😀x",
    });
    expect(rejected).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input", operation: "input.insert" },
    });
    expect(capped.snapshot).toMatchObject({ value: "ok", cursor: 2 });
  });

  it("does not leave a lone surrogate behind during editing", () => {
    const controller = new TextInputController({ value: "A\ud83dB" });

    key(controller, "ArrowLeft");
    dispatch(controller, { kind: "keyboard", key: "Backspace" });
    expect(controller.snapshot.value).toBe("AB");
    expect(controller.snapshot.cursor).toBe(1);
  });
});
