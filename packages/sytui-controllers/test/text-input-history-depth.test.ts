import { describe, expect, it } from "vitest";

import { TextInputController } from "../src/index.ts";

function command(controller: TextInputController, commandId: string, text?: string): void {
  const result = controller.dispatch({
    kind: "command",
    commandId,
    ...(text === undefined ? {} : { text }),
  });
  if (!result.ok) throw new Error(result.error.code);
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
});
