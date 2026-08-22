import { describe, expect, it } from "vitest";

import {
  ControllerSet,
  ListController,
  createControllerSetActionHandler,
  dispatchControllerSetAction,
} from "../src/index.ts";
import type { UIActionContext } from "@sytui/jsx";

function actionContext(
  inputRoute: UIActionContext["inputRoute"],
  overrides: Partial<UIActionContext> = {},
): UIActionContext {
  return {
    nodeId: "files",
    actionId: "plan",
    commandId: "files.open",
    inputRoute,
    ...(inputRoute === "keyboard" ? { key: "Enter" } : { gesture: "activate", button: "primary" }),
    ...overrides,
  };
}

describe("@sytui/ui controller action helpers", () => {
  it("uses one command map for equivalent keyboard and pointer actions", () => {
    const keyboardController = new ListController({
      items: [
        { id: "readme", label: "README" },
        { id: "plan", label: "PLAN" },
      ],
    });
    const pointerController = new ListController({
      items: [
        { id: "readme", label: "README" },
        { id: "plan", label: "PLAN" },
      ],
    });
    const keyboardSet = new ControllerSet({ files: keyboardController });
    const pointerSet = new ControllerSet({ files: pointerController });
    const actions = { "files.open": "files" } as const;

    const keyboard = dispatchControllerSetAction(keyboardSet, actions, actionContext("keyboard"));
    const pointer = dispatchControllerSetAction(pointerSet, actions, actionContext("pointer"));

    expect(keyboard).toMatchObject({
      ok: true,
      value: { commandId: "selection.select", snapshot: { activeIndex: 1 } },
    });
    expect(pointer).toMatchObject({
      ok: true,
      value: { commandId: "selection.select", snapshot: { activeIndex: 1 } },
    });
    expect(keyboardController.snapshot).toEqual(pointerController.snapshot);
  });

  it("returns typed failures for an unmapped public command", () => {
    const set = new ControllerSet({
      files: new ListController({ items: [{ id: "readme", label: "README" }] }),
    });
    const result = dispatchControllerSetAction(set, {}, actionContext("programmatic"));

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "controller-invalid-input",
        operation: "controller-action.route",
        received: ["files.open"],
      },
    });
  });

  it("creates a direct result handler suitable for action registry registration", () => {
    const controller = new ListController({
      items: [
        { id: "readme", label: "README" },
        { id: "plan", label: "PLAN" },
      ],
    });
    const set = new ControllerSet({ files: controller });
    const handler = createControllerSetActionHandler(set, { "files.open": "files" });

    expect(handler(actionContext("pointer"))).toMatchObject({
      ok: true,
      value: { commandId: "selection.select", snapshot: { activeIndex: 1 } },
    });
  });

  it("preserves controller errors after the named set is disposed", () => {
    const set = new ControllerSet({
      files: new ListController({ items: [{ id: "readme", label: "README" }] }),
    });
    expect(set.dispose()).toMatchObject({ ok: true });

    const result = dispatchControllerSetAction(
      set,
      { "files.open": "files" },
      actionContext("programmatic"),
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "controller-disposed", operation: "selection.dispatch" },
    });
  });
});
