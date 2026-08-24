import { describe, expect, it } from "vitest";

import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import {
  InputInteractionHost,
  type InputMouseEvent,
  type InputInteractionCommandHandler,
} from "../src/index.ts";

function mouse(
  action: InputMouseEvent["action"],
  column: number,
  row: number,
  modifiers: InputMouseEvent["modifiers"] = [],
): InputMouseEvent {
  return Object.freeze({
    type: "mouse",
    action,
    button: action === "release" ? "none" : "primary",
    column,
    row,
    delta: 0,
    modifiers: Object.freeze([...modifiers]),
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
    hitTester.replace([
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 2, row: 1, width: 8, height: 3 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "canvas.drag",
      title: "drag canvas",
      source: "focused-component",
      targetId: 2n,
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    }),
  ).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "canvas.scroll",
      title: "scroll canvas",
      source: "focused-component",
      targetId: 2n,
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
  ).toMatchObject({ ok: true });
  return new InputInteractionHost({ commands, dispatcher, focus, hitTester, onCommand });
}

describe("SyTUI pointer lifecycle host bridge", () => {
  it("dispatches drag press, move, release, and cancel commands with bounded metadata", () => {
    const invocations: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture((invocation) => {
      invocations.push(invocation);
    });

    expect(host.dispatch(mouse("press", 3, 1, ["alt"]))).toMatchObject({
      ok: true,
      value: { command: { commandId: "canvas.drag", pointer: { phase: "press" } } },
    });
    expect(host.dispatch(mouse("move", 5, 2, ["ctrl", "shift"]))).toMatchObject({
      ok: true,
      value: { command: { commandId: "canvas.drag", pointer: { phase: "move" } } },
    });
    expect(host.dispatch(mouse("release", 5, 2))).toMatchObject({
      ok: true,
      value: { command: { commandId: "canvas.drag", pointer: { phase: "release" } } },
    });
    expect(invocations.map((invocation) => invocation.pointer?.phase)).toEqual([
      "press",
      "move",
      "release",
    ]);
    expect(invocations[1]?.pointer).toEqual({
      phase: "move",
      column: 5,
      row: 2,
      deltaColumn: 2,
      deltaRow: 1,
      modifiers: ["control", "shift"],
    });

    expect(host.dispatch(mouse("press", 4, 1, ["meta"]))).toMatchObject({ ok: true });
    expect(host.dispatch(mouse("move", 6, 2, ["shift"]))).toMatchObject({ ok: true });
    expect(host.cancelPointer()).toMatchObject({
      ok: true,
      value: { cancelled: true, targetId: 2n },
    });
    expect(invocations.at(-1)?.pointer).toEqual({
      phase: "cancel",
      column: 6,
      row: 2,
      deltaColumn: 2,
      deltaRow: 1,
      modifiers: ["shift"],
    });
  });

  it("keeps wheel sign, aggregate delta, coordinates, and modifiers on semantic commands", () => {
    const invocations: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture((invocation) => {
      invocations.push(invocation);
    });
    const results = host.dispatchBatch([
      {
        type: "mouse",
        action: "wheel",
        button: "none",
        column: 4,
        row: 2,
        delta: -1,
        modifiers: ["ctrl", "alt"],
        routeGeneration: "0",
      },
      {
        type: "mouse",
        action: "wheel",
        button: "none",
        column: 4,
        row: 2,
        delta: -1,
        modifiers: ["ctrl", "alt"],
        routeGeneration: "0",
      },
    ]);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      ok: true,
      value: {
        command: {
          commandId: "canvas.scroll",
          pointer: {
            phase: "wheel",
            column: 4,
            row: 2,
            deltaColumn: 0,
            deltaRow: -2,
            modifiers: ["control", "alt"],
          },
        },
      },
    });
    expect(results[1]).toMatchObject({ ok: true, value: { command: null } });
    expect(invocations).toHaveLength(1);

    const horizontal = host.dispatchBatch([
      {
        type: "mouse",
        action: "wheel",
        button: "none",
        column: 4,
        row: 2,
        delta: 0,
        deltaColumn: -1,
        modifiers: ["shift"],
        routeGeneration: "0",
      },
      {
        type: "mouse",
        action: "wheel",
        button: "none",
        column: 4,
        row: 2,
        delta: 0,
        deltaColumn: -1,
        modifiers: ["shift"],
        routeGeneration: "0",
      },
    ]);
    expect(horizontal[0]).toMatchObject({
      ok: true,
      value: {
        command: {
          commandId: "canvas.scroll",
          pointer: { deltaColumn: -2, deltaRow: 0, modifiers: ["shift"] },
        },
      },
    });
    expect(horizontal[1]).toMatchObject({ ok: true, value: { command: null } });
    expect(invocations).toHaveLength(2);
  });
});
