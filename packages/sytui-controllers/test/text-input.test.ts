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

function modifiedKey(
  controller: TextInputController,
  value: string,
  modifiers: readonly ("alt" | "control" | "meta" | "shift")[],
): void {
  dispatch(controller, { kind: "keyboard", key: value, modifiers });
}

function insert(controller: TextInputController, text: string): void {
  dispatch(controller, { kind: "command", commandId: "input.insert", text });
}

describe("TextInputController Unicode editing", () => {
  it("moves across complete grapheme clusters without splitting the caret", () => {
    const family = "👨‍👩‍👧‍👦";
    const combining = "e\u0301";
    const value = `A😀${family}${combining}中Z`;
    const controller = new TextInputController({ value });

    expect(controller.snapshot.cursor).toBe(value.length);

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
    expect(controller.snapshot.cursor).toBe(0);
    key(controller, "ArrowRight");
    expect(controller.snapshot.cursor).toBe(1);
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
    expect(controller.snapshot.cursor).toBe(0);
  });

  it("treats paste as one bounded insertion without splitting its caret", () => {
    const family = "👨‍👩‍👧‍👦";
    const pasted = `A${family}e\u0301中`;
    const controller = new TextInputController({ maxLength: pasted.length });

    insert(controller, pasted);
    expect(controller.snapshot.value).toBe(pasted);
    expect(controller.snapshot.cursor).toBe(pasted.length);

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

  it("rejects malformed UTF-16 mutations without changing the snapshot", () => {
    const controller = new TextInputController({ value: "ok" });
    const before = controller.snapshot;

    expect(
      controller.dispatch({ kind: "command", commandId: "input.insert", text: "\ud83d" }),
    ).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input", operation: "input.insert" },
    });
    expect(controller.setValue("bad\udc00")).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input", operation: "input.set-value" },
    });
    expect(controller.snapshot).toBe(before);

    const keyboard = controller.dispatch({ kind: "keyboard", key: "\ud83d" });
    expect(keyboard).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input", operation: "input.keyboard" },
    });
  });

  it("snaps insertion after a newly merged grapheme cluster", () => {
    const controller = new TextInputController({ value: "👨👩" });

    key(controller, "Home");
    key(controller, "ArrowRight");
    insert(controller, "\u200d");
    expect(controller.snapshot.value).toBe("👨‍👩");
    expect(controller.snapshot.cursor).toBe(controller.snapshot.value.length);
    key(controller, "ArrowLeft");
    expect(controller.snapshot.cursor).toBe(0);
  });

  it("snaps deletion to the boundary of a grapheme merged by the edit", () => {
    const controller = new TextInputController({ value: "👨‍👩‍X😀" });

    key(controller, "Home");
    key(controller, "ArrowRight");
    dispatch(controller, { kind: "keyboard", key: "Delete" });

    expect(controller.snapshot.value).toBe("👨‍👩‍😀");
    expect(controller.snapshot.cursor).toBe(controller.snapshot.value.length);
  });

  it("does not leave a lone surrogate behind during editing", () => {
    const controller = new TextInputController({ value: "A\ud83dB" });

    key(controller, "ArrowLeft");
    dispatch(controller, { kind: "keyboard", key: "Backspace" });
    expect(controller.snapshot.value).toBe("AB");
    expect(controller.snapshot.cursor).toBe(1);
  });

  it("tracks explicit focus and blur commands without changing text", () => {
    const controller = new TextInputController({ value: "stable" });

    dispatch(controller, { kind: "command", commandId: "input.focus" });
    expect(controller.snapshot.focused).toBe(true);
    dispatch(controller, { kind: "command", commandId: "input.blur" });

    expect(controller.snapshot).toMatchObject({ value: "stable", cursor: 6, focused: false });
  });

  it("accepts parser key names and familiar control editing keys at the controller boundary", () => {
    const controller = new TextInputController({ value: "abc" });

    key(controller, "home");
    expect(controller.snapshot.cursor).toBe(0);
    key(controller, "right");
    expect(controller.snapshot.cursor).toBe(1);
    key(controller, "end");
    expect(controller.snapshot.cursor).toBe(3);
    key(controller, "backspace");
    expect(controller.snapshot.value).toBe("ab");

    const aliases = new TextInputController({ value: "ab" });
    key(aliases, "home");
    key(aliases, "kp-right");
    key(aliases, "del");
    expect(aliases.snapshot.value).toBe("a");

    modifiedKey(controller, "a", ["control"]);
    expect(controller.snapshot.cursor).toBe(0);
    modifiedKey(controller, "d", ["control"]);
    expect(controller.snapshot.value).toBe("b");
    modifiedKey(controller, "e", ["control"]);
    expect(controller.snapshot.cursor).toBe(1);
    modifiedKey(controller, "h", ["control"]);
    expect(controller.snapshot.value).toBe("");
  });

  it("supports direct Unicode keyboard insertion without treating named keys as text", () => {
    const controller = new TextInputController();

    key(controller, "😀");
    key(controller, "e\u0301");
    expect(controller.snapshot.value).toBe("😀e\u0301");
    expect(controller.snapshot.cursor).toBe("😀e\u0301".length);

    const named = controller.dispatch({ kind: "keyboard", key: "pageup" });
    expect(named).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input", operation: "input.keyboard" },
    });
    const control = controller.dispatch({ kind: "keyboard", key: "\u0001" });
    expect(control).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input", operation: "input.keyboard" },
    });
  });
});
