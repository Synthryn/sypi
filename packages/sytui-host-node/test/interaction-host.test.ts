import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type CommandInvocation,
} from "@sytui/core";
import { InputInteractionHost, InputParser, type InputParserEvent } from "../src/index.ts";

const escape = String.fromCharCode(0x1b);

function registerButton(
  dispatcher: EventDispatcher,
  focus: FocusManager,
  commands: CommandRegistry,
  hitTester: HitTester,
): void {
  expect(
    dispatcher.registerTarget({
      nodeId: 2n,
      parentId: null,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }).ok,
  ).toBe(true);
  expect(focus.registerScope({ id: "main", nodeIds: [2n] }).ok).toBe(true);
  expect(
    commands.register({
      id: "button.activate",
      title: "activate button",
      source: "focused-component",
      keyboardRoutes: [{ keys: [{ key: "enter" }] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }).ok,
  ).toBe(true);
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
    ]).ok,
  ).toBe(true);
}

function hostFixture(
  overrides: Readonly<{
    readonly onCommand?: (invocation: CommandInvocation) => void;
    readonly onText?: (text: string) => void;
  }> = {},
) {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  registerButton(dispatcher, focus, commands, hitTester);
  const seen: string[] = [];
  expect(dispatcher.addListener(2n, "target", (event) => seen.push(event.kind))).toMatchObject({
    ok: true,
  });
  const host = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand: overrides.onCommand,
    onText: (event) => overrides.onText?.(event.text),
  });
  return { focus, host, seen };
}

function parse(input: string): readonly InputParserEvent[] {
  return new InputParser().feed(input, { atMs: 1 });
}

function firstEvent(events: readonly InputParserEvent[]): InputParserEvent {
  const event = events.at(0);
  if (event === undefined) throw new Error("input fixture did not produce an event");
  return event;
}

describe("SyTUI input interaction host", () => {
  it("routes keyboard activation to the focused target", () => {
    const { focus, host, seen } = hostFixture();
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const event = firstEvent(parse("\r"));
    const result = host.dispatch(event);
    expect(result).toMatchObject({
      ok: true,
      value: {
        route: "keyboard",
        handled: true,
        targetId: 2n,
        command: { commandId: "button.activate", inputRoute: "keyboard" },
      },
    });
    expect(seen).toEqual(["keyboard"]);
  });

  it("invokes one typed app handler for keyboard and pointer activations", () => {
    const calls: string[] = [];
    const { focus, host } = hostFixture({
      onCommand: (invocation) => calls.push(`${invocation.commandId}:${invocation.inputRoute}`),
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(host.dispatch(firstEvent(parse("\r")))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(host.dispatchBatch(parse(`${escape}[<0;3;2M${escape}[<0;3;2m`))).toHaveLength(2);
    expect(calls).toEqual(["button.activate:keyboard", "button.activate:pointer"]);
  });

  it("redacts thrown app handler messages", () => {
    const { focus, host } = hostFixture({
      onCommand: () => {
        throw new Error("secret application state");
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const result = host.dispatch(firstEvent(parse("\r")));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "interaction-event-failed", redacted: true },
    });
    expect(JSON.stringify(result)).not.toContain("secret application state");
  });

  it("routes mouse activation through focus, hit ownership, and release", () => {
    const { focus, host, seen } = hostFixture();
    const events = parse(`${escape}[<0;3;2M${escape}[<0;3;2m`);
    const results = host.dispatchBatch(events);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: 2n },
    });
    expect(results[1]).toMatchObject({
      ok: true,
      value: {
        route: "pointer",
        handled: true,
        targetId: 2n,
        command: { commandId: "button.activate", inputRoute: "pointer" },
        pointer: { activated: true, cancelled: false },
      },
    });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(seen).toEqual(["pointer", "pointer"]);
  });

  it("keeps pointer capture and cancellation available to the host owner", () => {
    const { host } = hostFixture();
    const press = firstEvent(parse(`${escape}[<0;3;2M`));
    expect(host.dispatch(press)).toMatchObject({ ok: true, value: { targetId: 2n } });
    expect(host.capturePointer(2n)).toEqual({ ok: true, value: true });
    const move = firstEvent(parse(`${escape}[<32;9;2M`));
    expect(host.dispatch(move)).toMatchObject({
      ok: true,
      value: { targetId: 2n, pointer: { captured: true } },
    });
    expect(host.cancelPointer()).toMatchObject({
      ok: true,
      value: { targetId: 2n, cancelled: true, event: { event: { kind: "pointer" } } },
    });
  });

  it("keeps text, resize, and terminal focus deterministic without swallowing errors", () => {
    const text: string[] = [];
    const { host } = hostFixture({ onText: (value) => text.push(value) });
    const parser = new InputParser();
    const textEvent = firstEvent(parser.feed("hello", { atMs: 1 }));
    expect(host.dispatch(textEvent)).toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    expect(text).toEqual(["hello"]);
    expect(host.dispatch({ type: "focus", focused: false, routeGeneration: "0" })).toMatchObject({
      ok: true,
      value: { route: "focus", handled: true, terminalFocused: false },
    });
    expect(
      host.dispatch({ type: "resize", columns: 80, rows: 24, routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { route: "resize", viewport: { columns: 80, rows: 24 } },
    });
    expect(host.snapshot).toEqual({
      terminalFocused: false,
      viewport: { columns: 80, rows: 24 },
    });
  });
});
