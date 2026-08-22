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
});
