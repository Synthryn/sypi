import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type CommandInvocation,
} from "@sytui/core";
import {
  InputInteractionHost,
  type InputInteractionCommandHandler,
  type InputMouseEvent,
} from "../src/index.ts";

function mouse(action: InputMouseEvent["action"], column: number, row: number): InputMouseEvent {
  return Object.freeze({
    type: "mouse",
    action,
    button: action === "release" ? "none" : "primary",
    column,
    row,
    delta: 0,
    modifiers: Object.freeze([]),
    routeGeneration: "0",
  });
}

function fixture(onCommand: InputInteractionCommandHandler) {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  expect(
    dispatcher.registerTarget({
      nodeId: 2n,
      parentId: null,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }),
  ).toMatchObject({ ok: true });
  expect(focus.registerScope({ id: "main", nodeIds: [2n] })).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "button.activate",
      title: "activate button",
      source: "focused-component",
      targetId: 2n,
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }),
  ).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "button.drag",
      title: "drag button",
      source: "focused-component",
      targetId: 2n,
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    }),
  ).toMatchObject({ ok: true });
  expect(
    hitTester.replace([
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 2, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toMatchObject({ ok: true });
  return new InputInteractionHost({ commands, dispatcher, focus, hitTester, onCommand });
}

describe("SyTUI pointer route selection", () => {
  it("uses activation for a click and drag after capture", () => {
    const invocations: CommandInvocation[] = [];
    const host = fixture((invocation) => {
      invocations.push(invocation);
    });

    expect(host.dispatch(mouse("press", 3, 1))).toMatchObject({
      ok: true,
      value: { command: null, pointer: { activated: false, captured: false } },
    });
    expect(host.dispatch(mouse("release", 3, 1))).toMatchObject({
      ok: true,
      value: {
        command: { commandId: "button.activate", gesture: "activate" },
        pointer: { activated: true, captured: false },
      },
    });

    expect(host.dispatch(mouse("press", 3, 1))).toMatchObject({ ok: true });
    expect(host.dispatch(mouse("move", 12, 8))).toMatchObject({
      ok: true,
      value: {
        command: { commandId: "button.drag", gesture: "drag" },
        pointer: { captured: true },
      },
    });
    expect(host.dispatch(mouse("release", 12, 8))).toMatchObject({
      ok: true,
      value: {
        command: { commandId: "button.drag", gesture: "drag" },
        pointer: { captured: true },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "button.activate",
      "button.drag",
      "button.drag",
    ]);
  });
});
