import { describe, expect, it } from "vitest";

import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import {
  InputInteractionHost,
  type InputInteractionHandlerResult,
  type InputTextEvent,
} from "../src/index.ts";

function hostFixture(
  onText: (event: InputTextEvent) => InputInteractionHandlerResult,
  onTextAsync?: (event: InputTextEvent) => InputInteractionHandlerResult | Promise<void>,
) {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  for (const nodeId of [1n, 2n]) {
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
  expect(focus.registerScope({ id: "main", nodeIds: [1n, 2n] })).toMatchObject({ ok: true });
  expect(
    hitTester.replace([
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 1, row: 0, width: 3, height: 2 },
        layer: "content",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toMatchObject({ ok: true });
  const host = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onText,
    ...(onTextAsync === undefined ? {} : { onTextAsync }),
  });
  expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
  return { focus, host };
}

function start(routeGeneration = "0"): InputTextEvent {
  return { type: "text", text: "かな", composition: "start", routeGeneration };
}

function staleEnd(routeGeneration = "0"): InputTextEvent {
  return { type: "text", text: "完了", composition: "end", routeGeneration };
}

function phaseFor(event: InputTextEvent): string {
  return event.composition ?? "text";
}

const pointerPress = {
  type: "mouse" as const,
  action: "press" as const,
  button: "primary" as const,
  column: 2,
  row: 1,
  delta: 0 as const,
  modifiers: [] as const,
  routeGeneration: "0",
};

describe("interaction composition ownership", () => {
  it("cancels synchronously before Tab, pointer, route, and terminal focus transitions", () => {
    const phases: string[] = [];
    const { focus, host } = hostFixture((event) => {
      phases.push(phaseFor(event));
      return true;
    });
    expect(host.dispatch(start())).toMatchObject({ ok: true });
    expect(
      host.dispatch({ type: "key", key: "tab", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
    });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(host.dispatch(staleEnd())).toMatchObject({ ok: true, value: { handled: false } });

    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(host.dispatch(start())).toMatchObject({ ok: true });
    expect(host.dispatch({ ...pointerPress, routeGeneration: "0" })).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(host.dispatch(staleEnd())).toMatchObject({ ok: true, value: { handled: false } });

    expect(host.dispatch({ ...start(), routeGeneration: "0" })).toMatchObject({ ok: true });
    expect(
      host.dispatch({ type: "key", key: "x", modifiers: [], routeGeneration: "1" }),
    ).toMatchObject({
      ok: true,
    });
    expect(host.dispatch(staleEnd("1"))).toMatchObject({ ok: true, value: { handled: false } });

    expect(host.dispatch(start("1"))).toMatchObject({ ok: true });
    expect(host.dispatch({ type: "focus", focused: false, routeGeneration: "1" })).toMatchObject({
      ok: true,
    });
    expect(host.dispatch(staleEnd("1"))).toMatchObject({ ok: true, value: { handled: false } });
    expect(phases).toEqual([
      "start",
      "cancel",
      "start",
      "cancel",
      "start",
      "cancel",
      "start",
      "cancel",
    ]);
  });

  it("awaits cancellation before asynchronous pointer transfer and rejects stale end", async () => {
    const phases: string[] = [];
    const { focus, host } = hostFixture(
      () => false,
      async (event) => {
        await Promise.resolve();
        phases.push(phaseFor(event));
      },
    );
    expect(await host.dispatchAsync(start())).toMatchObject({ ok: true });
    expect(await host.dispatchAsync(pointerPress)).toMatchObject({ ok: true });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(await host.dispatchAsync(staleEnd())).toMatchObject({
      ok: true,
      value: { handled: false },
    });
    expect(phases).toEqual(["start", "cancel"]);
  });
});
