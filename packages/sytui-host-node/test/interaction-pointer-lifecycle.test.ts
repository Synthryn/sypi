import { describe, expect, it } from "vitest";

import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import {
  InputInteractionHost,
  InputParser,
  type InputInteractionAsyncCommandHandler,
  type InputMouseEvent,
  type InputInteractionCommandHandler,
  type InputParserEvent,
} from "../src/index.ts";
import { createWheelBurst } from "../src/interaction-wheel.ts";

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

function nativePointer(
  action: InputMouseEvent["action"],
  pointerId: number,
  device: NonNullable<InputMouseEvent["device"]> = "touch",
  column = 3,
  row = 1,
): InputMouseEvent {
  return Object.freeze({
    type: "mouse",
    action,
    button: action === "press" ? "primary" : "none",
    column,
    row,
    delta: 0,
    device,
    isPrimary: true,
    contactCount: 1,
    contactPolicy: "single-primary",
    modifiers: Object.freeze([]),
    pointerId,
    routeGeneration: "0",
  });
}

function fixture(
  onCommand: InputInteractionCommandHandler | undefined,
  onCommandAsync?: InputInteractionAsyncCommandHandler,
) {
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
  return new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand,
    onCommandAsync,
  });
}

function firstEvent<Value>(values: readonly Value[]): Value {
  const value = values[0];
  if (value === undefined) throw new Error("pointer parser fixture emitted no event");
  return value;
}

function asyncCancellationHandler(
  calls: Parameters<InputInteractionCommandHandler>[0][],
  notifications: ReadonlyMap<string, () => void>,
  waits: ReadonlyMap<string, Promise<void>>,
): InputInteractionAsyncCommandHandler {
  return async (invocation) => {
    calls.push(invocation);
    notifications.get(invocation.pointer?.phase ?? "")?.();
    await (waits.get(invocation.pointer?.phase ?? "") ?? Promise.resolve());
  };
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

  it("preserves native touch identity and cancels the matching contact", () => {
    const invocations: Parameters<InputInteractionCommandHandler>[0][] = [];
    const parser = new InputParser();
    const host = fixture((invocation) => {
      invocations.push(invocation);
    });

    const press = parser.pointer({
      action: "press",
      atMs: 1,
      button: "primary",
      column: 3,
      contactCount: 1,
      contactPolicy: "single-primary",
      device: "touch",
      isPrimary: true,
      pointerId: 9,
      row: 1,
    });
    expect(press).toHaveLength(1);
    expect(host.dispatch(firstEvent(press))).toMatchObject({
      ok: true,
      value: {
        command: {
          pointer: {
            contactCount: 1,
            contactPolicy: "single-primary",
            device: "touch",
            isPrimary: true,
            pointerId: 9,
          },
        },
      },
    });
    const cancel = parser.pointer({
      action: "cancel",
      atMs: 2,
      column: 3,
      device: "touch",
      pointerId: 9,
      row: 1,
    });
    expect(cancel).toHaveLength(1);
    expect(host.dispatch(firstEvent(cancel))).toMatchObject({
      ok: true,
      value: { pointer: { cancelled: true, targetId: 2n } },
    });
    expect(invocations[0]?.pointer).toMatchObject({
      contactPolicy: "single-primary",
      device: "touch",
      pointerId: 9,
    });
  });

  it("ignores a release or move from a different device with the same identity", () => {
    const invocations: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture((invocation) => {
      invocations.push(invocation);
    });

    expect(host.dispatch(nativePointer("press", 9))).toMatchObject({ ok: true });
    expect(host.dispatch(nativePointer("move", 9, "mouse", 20))).toMatchObject({
      ok: true,
      value: { handled: false, pointer: null, targetId: null },
    });
    expect(host.dispatch(nativePointer("release", 9, "mouse"))).toMatchObject({
      ok: true,
      value: { handled: false, pointer: null, targetId: null },
    });
    expect(host.dispatch(nativePointer("release", 9))).toMatchObject({
      ok: true,
      value: { pointer: { activated: true, targetId: 2n } },
    });
    expect(invocations.map((invocation) => invocation.pointer?.phase)).toEqual([
      "press",
      "release",
    ]);
  });

  it("ignores a cancel from a different contact and preserves the active contact", () => {
    const invocations: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture((invocation) => {
      invocations.push(invocation);
    });

    expect(host.dispatch(nativePointer("press", 9))).toMatchObject({ ok: true });
    expect(host.dispatch(nativePointer("cancel", 10))).toMatchObject({
      ok: true,
      value: { handled: false, pointer: null, targetId: null },
    });
    expect(host.dispatch(nativePointer("cancel", 9))).toMatchObject({
      ok: true,
      value: { pointer: { cancelled: true, targetId: 2n } },
    });
    expect(invocations.map((invocation) => invocation.pointer?.phase)).toEqual(["press"]);
  });

  it("rejects a second contact without replacing the active pointer", () => {
    const invocations: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture((invocation) => {
      invocations.push(invocation);
    });

    expect(host.dispatch(nativePointer("press", 9))).toMatchObject({ ok: true });
    expect(host.dispatch(nativePointer("press", 10))).toMatchObject({
      ok: false,
      error: { code: "interaction-pointer-invalid" },
    });
    expect(host.dispatch(nativePointer("release", 9))).toMatchObject({
      ok: true,
      value: { pointer: { activated: true, targetId: 2n } },
    });
    expect(invocations.map((invocation) => invocation.pointer?.pointerId)).toEqual([9, 9]);
  });

  it("uses the nonzero active touch identity for pointer capture", () => {
    const host = fixture(undefined);

    expect(host.dispatch(nativePointer("press", 9))).toMatchObject({ ok: true });
    expect(host.capturePointer(2n)).toEqual({ ok: true, value: true });
    expect(host.dispatch(nativePointer("move", 9, "touch", 20))).toMatchObject({
      ok: true,
      value: { pointer: { captured: true, targetId: 2n } },
    });
    expect(host.releasePointerCapture()).toEqual({ ok: true, value: true });
    expect(host.dispatch(nativePointer("move", 9))).toMatchObject({
      ok: true,
      value: { pointer: { captured: false, targetId: 2n } },
    });
  });

  it("fails closed instead of collapsing simultaneous contacts", () => {
    const host = fixture(undefined);
    expect(
      host.dispatch({
        action: "press",
        button: "primary",
        column: 3,
        contactCount: 2,
        contactPolicy: "multi-contact",
        device: "touch",
        isPrimary: true,
        modifiers: [],
        pointerId: 1,
        row: 1,
        routeGeneration: "0",
        type: "mouse",
        delta: 0,
      }),
    ).toMatchObject({ ok: false, error: { code: "interaction-pointer-invalid" } });
  });

  it("awaits one async drag cancellation on focus loss, route change, and suspend", async () => {
    const cancellationEvents: readonly InputParserEvent[] = [
      { type: "focus", focused: false, routeGeneration: "0" },
      { type: "control", kind: "c0", command: "x", recognized: false, routeGeneration: "next" },
      { type: "signal", signal: "suspend", routeGeneration: "0" },
    ];

    for (const cancellationEvent of cancellationEvents) {
      const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
      let cancelStarted: (() => void) | undefined;
      let releaseCancel: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        cancelStarted = resolve;
      });
      const finish = new Promise<void>((resolve) => {
        releaseCancel = resolve;
      });
      const waits = new Map<string, Promise<void>>([["cancel", finish]]);
      const notifications = new Map<string, () => void>([["cancel", () => cancelStarted?.()]]);
      const host = fixture(undefined, asyncCancellationHandler(calls, notifications, waits));

      await expect(
        host.dispatchAsync({
          type: "mouse",
          action: "press",
          button: "primary",
          column: 3,
          row: 2,
          delta: 0,
          modifiers: [],
          routeGeneration: "0",
        }),
      ).resolves.toMatchObject({ ok: true, value: { command: { commandId: "canvas.drag" } } });

      const first = host.dispatchAsync(cancellationEvent);
      await started;
      expect(calls.filter((call) => call.pointer?.phase === "cancel")).toHaveLength(1);
      const second = host.dispatchAsync(cancellationEvent);
      await Promise.resolve();
      expect(calls.filter((call) => call.pointer?.phase === "cancel")).toHaveLength(1);
      releaseCancel?.();
      await expect(first).resolves.toMatchObject({ ok: true });
      await expect(second).resolves.toMatchObject({ ok: true });
      expect(calls.filter((call) => call.pointer?.phase === "cancel")).toHaveLength(1);
    }
  });

  it("does not let a new pointer press overtake an async drag cancellation", async () => {
    const calls: Parameters<InputInteractionCommandHandler>[0][] = [];
    let cancelStarted: (() => void) | undefined;
    let releaseCancel: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      cancelStarted = resolve;
    });
    const finish = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    const host = fixture(
      undefined,
      asyncCancellationHandler(
        calls,
        new Map<string, () => void>([["cancel", () => cancelStarted?.()]]),
        new Map<string, Promise<void>>([["cancel", finish]]),
      ),
    );

    await expect(host.dispatchAsync(mouse("press", 3, 1))).resolves.toMatchObject({ ok: true });
    const focusLoss = host.dispatchAsync({
      type: "focus",
      focused: false,
      routeGeneration: "0",
    });
    await started;

    const nextPress = host.dispatchAsync(mouse("press", 4, 1));
    await expect(Promise.race([nextPress.then(() => true), Promise.resolve(false)])).resolves.toBe(
      false,
    );
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel"]);

    releaseCancel?.();
    await expect(focusLoss).resolves.toMatchObject({ ok: true });
    await expect(nextPress).resolves.toMatchObject({ ok: true });
    expect(calls.map((call) => call.pointer?.phase)).toEqual(["press", "cancel", "press"]);
  });

  it("keeps drag ownership for a release that arrives outside the hit region", () => {
    const invocations: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture((invocation) => {
      invocations.push(invocation);
    });

    expect(host.dispatch(mouse("press", 3, 1))).toMatchObject({ ok: true });
    expect(host.dispatch(mouse("release", 20, 1))).toMatchObject({
      ok: true,
      value: {
        command: {
          commandId: "canvas.drag",
          pointer: { phase: "release", column: 20, row: 1 },
        },
        pointer: { captured: true, cancelled: true, ownerId: 2n, targetId: 2n },
      },
    });
    expect(invocations.map((invocation) => invocation.pointer?.phase)).toEqual([
      "press",
      "release",
    ]);
  });

  it("does not start a drag on the target entered during an existing press", () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    for (const nodeId of [2n, 3n]) {
      expect(
        dispatcher.registerTarget({
          nodeId,
          parentId: null,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        }),
      ).toMatchObject({ ok: true });
    }
    expect(focus.registerScope({ id: "main", nodeIds: [2n, 3n] })).toMatchObject({ ok: true });
    expect(
      hitTester.replace([
        {
          targetId: 2n,
          ownerId: 2n,
          rect: { column: 2, row: 1, width: 4, height: 3 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
        {
          targetId: 3n,
          ownerId: 3n,
          rect: { column: 8, row: 1, width: 4, height: 3 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toMatchObject({ ok: true });
    expect(
      commands.register({
        id: "other.drag",
        title: "drag other target",
        source: "focused-component",
        targetId: 3n,
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });
    const invocations: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });

    expect(host.dispatch(mouse("press", 3, 1))).toMatchObject({ ok: true });
    expect(host.dispatch(mouse("move", 9, 1))).toMatchObject({
      ok: true,
      value: {
        command: null,
        pointer: { ownerId: 3n, targetId: 3n },
      },
    });
    expect(invocations).toEqual([]);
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

  it("preserves vertical and horizontal SGR wheel metadata on semantic commands", () => {
    const invocations: Parameters<InputInteractionCommandHandler>[0][] = [];
    const host = fixture((invocation) => {
      invocations.push(invocation);
    });
    const parser = new InputParser();
    const events = parser.feed("\x1b[<64;4;3M\x1b[<65;4;3M\x1b[<66;4;3M\x1b[<67;4;3M", { atMs: 1 });

    expect(events).toHaveLength(4);
    expect(host.dispatchBatch(events)).toHaveLength(4);
    expect(invocations.map((invocation) => invocation.pointer)).toEqual([
      {
        phase: "wheel",
        column: 3,
        row: 2,
        deltaColumn: 0,
        deltaRow: -1,
        modifiers: [],
      },
      {
        phase: "wheel",
        column: 3,
        row: 2,
        deltaColumn: 0,
        deltaRow: 1,
        modifiers: [],
      },
      {
        phase: "wheel",
        column: 3,
        row: 2,
        deltaColumn: -1,
        deltaRow: 0,
        modifiers: [],
      },
      {
        phase: "wheel",
        column: 3,
        row: 2,
        deltaColumn: 1,
        deltaRow: 0,
        modifiers: [],
      },
    ]);

    const horizontalBurst = createWheelBurst(
      parser.feed("\x1b[<66;4;3M\x1b[<66;4;3M", { atMs: 2 }),
      0,
      () => ({ targetId: 2n, ownerId: 2n }),
    );
    expect(horizontalBurst).toMatchObject({
      axis: "horizontal",
      delta: 0,
      deltaColumn: -2,
      deltaRow: 0,
    });
  });

  it("keeps opposite diagonal wheel directions in separate bursts", () => {
    const parser = new InputParser();
    const sameDirection = [
      {
        type: "mouse" as const,
        action: "wheel" as const,
        button: "none" as const,
        column: 3,
        row: 2,
        delta: -1 as const,
        deltaColumn: 1 as const,
        modifiers: [],
        routeGeneration: "0",
      },
      {
        type: "mouse" as const,
        action: "wheel" as const,
        button: "none" as const,
        column: 3,
        row: 2,
        delta: -1 as const,
        deltaColumn: 1 as const,
        modifiers: [],
        routeGeneration: "0",
      },
    ];
    expect(createWheelBurst(sameDirection, 0, () => ({ targetId: 2n, ownerId: 2n }))).toMatchObject(
      { axis: "both", delta: -2, deltaColumn: 2, deltaRow: -2 },
    );

    const oppositeVertical = [sameDirection[0], { ...sameDirection[1], delta: 1 as const }];
    expect(createWheelBurst(oppositeVertical, 0, () => ({ targetId: 2n, ownerId: 2n }))).toBeNull();

    const parsed = parser.feed("\x1b[<66;4;3M\x1b[<67;4;3M", { atMs: 3 });
    expect(parsed).toMatchObject([
      { type: "mouse", action: "wheel", delta: 0, deltaColumn: -1 },
      { type: "mouse", action: "wheel", delta: 0, deltaColumn: 1 },
    ]);
  });
});
