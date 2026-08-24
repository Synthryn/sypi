import { describe, expect, it } from "vitest";

import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import {
  InputInteractionHost,
  type InputInteractionLifecycle,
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
    routeGeneration: "hover",
  });
}

interface HoverHandlers {
  readonly onMouse?: (event: InputMouseEvent) => boolean | void;
  readonly onMouseAsync?: (
    event: InputMouseEvent,
    context?: { readonly signal: AbortSignal },
  ) => boolean | void | Promise<boolean | void>;
  readonly lifecycle?: InputInteractionLifecycle;
}

interface HoverLifecycleFixture {
  readonly controller: AbortController;
  readonly lifecycle: InputInteractionLifecycle;
  readonly state: { active: number };
}

function hoverLifecycle(): HoverLifecycleFixture {
  const controller = new AbortController();
  const state = { active: 0 };
  const lifecycle: InputInteractionLifecycle = {
    signal: controller.signal,
    beginCallback: () => {
      state.active += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        state.active -= 1;
      };
    },
  };
  return { controller, lifecycle, state };
}

function uninitializedMotionGate(): never {
  throw new Error("first pointer motion gate was not initialized");
}

function createHost(
  onCommand: (commandId: string) => void,
  handlers: HoverHandlers = {},
): InputInteractionHost {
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
  return new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand: (invocation) => {
      onCommand(invocation.commandId);
    },
    onMouse: handlers.onMouse,
    onMouseAsync: handlers.onMouseAsync,
    lifecycle: handlers.lifecycle,
  });
}

describe("SyTUI pointer hover host bridge", () => {
  it("hit-tests bare motion, reports owner transitions, and never arms drag", () => {
    const commands: string[] = [];
    const host = createHost((commandId) => commands.push(commandId));

    expect(host.dispatch(mouse("move", 3, 1))).toMatchObject({
      ok: true,
      value: {
        handled: true,
        pointer: { ownerId: 2n, targetId: 2n },
        targetId: 2n,
      },
    });
    expect(host.dispatch(mouse("move", 4, 1))).toMatchObject({
      ok: true,
      value: {
        handled: false,
        pointer: { ownerId: 2n, targetId: 2n },
        targetId: 2n,
      },
    });
    expect(host.dispatch(mouse("move", 20, 1))).toMatchObject({
      ok: true,
      value: {
        handled: true,
        pointer: { ownerId: null, targetId: null },
        targetId: null,
      },
    });
    expect(host.dispatch(mouse("move", 20, 1))).toMatchObject({
      ok: true,
      value: {
        handled: false,
        pointer: { ownerId: null, targetId: null },
        targetId: null,
      },
    });
    expect(commands).toEqual([]);
  });

  it("invokes sync and async fallback handlers after idle-motion hit testing", async () => {
    const syncEvents: InputMouseEvent[] = [];
    const syncHost = createHost(() => undefined, {
      onMouse: (event) => {
        syncEvents.push(event);
        return false;
      },
    });
    expect(syncHost.dispatch(mouse("move", 3, 1))).toMatchObject({
      ok: true,
      value: { handled: true, pointer: { ownerId: 2n } },
    });
    expect(syncHost.dispatch(mouse("move", 4, 1))).toMatchObject({
      ok: true,
      value: { handled: false, pointer: { ownerId: 2n } },
    });
    expect(syncEvents.map((event) => event.action)).toEqual(["move", "move"]);

    const asyncEvents: InputMouseEvent[] = [];
    const asyncHost = createHost(() => undefined, {
      onMouseAsync: (event) => {
        asyncEvents.push(event);
        return Promise.resolve(false);
      },
    });
    expect(await asyncHost.dispatchAsync(mouse("move", 3, 1))).toMatchObject({
      ok: true,
      value: { handled: true, pointer: { ownerId: 2n } },
    });
    expect(await asyncHost.dispatchAsync(mouse("move", 4, 1))).toMatchObject({
      ok: true,
      value: { handled: false, pointer: { ownerId: 2n } },
    });
    expect(asyncEvents.map((event) => event.action)).toEqual(["move", "move"]);
  });

  it("coalesces a raw motion flood behind one slow async callback", async () => {
    let releaseFirst: () => void = uninitializedMotionGate;
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const events: InputMouseEvent[] = [];
    let callbackIndex = 0;
    const callbackGates: readonly [Promise<void>, Promise<void>, Promise<void>, Promise<void>] = [
      firstDone,
      Promise.resolve(),
      Promise.resolve(),
      Promise.resolve(),
    ];
    const host = createHost(() => undefined, {
      onMouseAsync: async (event) => {
        events.push(event);
        const gate = callbackGates[Math.min(callbackIndex, callbackGates.length - 1)];
        callbackIndex += 1;
        await gate;
        return false;
      },
    });

    const batch = host.dispatchBatchAsync([
      mouse("move", 3, 1),
      mouse("move", 4, 1),
      mouse("move", 5, 1),
      mouse("move", 6, 1),
    ]);
    await expect(batch).resolves.toHaveLength(4);
    expect(events.map(({ column }) => column)).toEqual([3]);

    releaseFirst();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(events.map(({ column }) => column)).toEqual([3, 6]);
  });

  it("cancels coalesced hover work at lifecycle abort without starting pending motion", async () => {
    const lifecycle = hoverLifecycle();
    let releaseFirst: (() => void) | undefined;
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const events: InputMouseEvent[] = [];
    const signals: AbortSignal[] = [];
    const missingContextSignal = new AbortController().signal;
    const callbackGates = [first, Promise.resolve()];
    const host = createHost(() => undefined, {
      lifecycle: lifecycle.lifecycle,
      onMouseAsync: async (event, context = { signal: missingContextSignal }) => {
        events.push(event);
        signals.push(context.signal);
        await callbackGates[events.length - 1];
        return false;
      },
    });

    await expect(host.dispatchAsync(mouse("move", 3, 1))).resolves.toMatchObject({ ok: true });
    await expect(host.dispatchAsync(mouse("move", 4, 1))).resolves.toMatchObject({ ok: true });
    expect(events.map(({ column }) => column)).toEqual([3]);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    expect(lifecycle.state.active).toBe(1);

    lifecycle.controller.abort();
    expect(signals[0]?.aborted).toBe(true);
    expect(lifecycle.state.active).toBe(0);

    releaseFirst?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(events.map(({ column }) => column)).toEqual([3]);
    await expect(host.dispatchAsync(mouse("move", 5, 1))).resolves.toMatchObject({ ok: true });
    expect(events.map(({ column }) => column)).toEqual([3]);
  });
});
