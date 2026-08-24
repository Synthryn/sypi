import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  createAccessibilitySnapshot,
  EventDispatcher,
  FocusManager,
  HitTester,
  type CommandInvocation,
  type SyntheticInteractionEvent,
} from "@sytui/core";
import {
  InputInteractionHost,
  InputParser,
  type InputInteractionAsyncCommandHandler,
  type InputInteractionCommandHandler,
  type InputInteractionHandlerResult,
  type InputInteractionArtifactSnapshot,
  type InputInteractionArtifactPreparation,
  type InputMouseEvent,
  type InputParserEvent,
} from "../src/index.ts";
import {
  isPointerTargetAllowed,
  type PointerAuthorizationScopes,
} from "../src/interaction-pointer-authorization.ts";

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
      keyboardRoutes: [
        { keys: [{ key: "Enter" }] },
        { keys: [{ key: "ArrowDown" }] },
        { keys: [{ key: "Tab" }] },
        { keys: [{ key: "q" }] },
      ],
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
    readonly onCommand?: InputInteractionCommandHandler;
    readonly onCommandAsync?: InputInteractionAsyncCommandHandler;
    readonly onMouse?: (event: InputMouseEvent) => InputInteractionHandlerResult;
    readonly onMouseAsync?: (
      event: InputMouseEvent,
    ) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;
    readonly onPaste?: (text: string) => InputInteractionHandlerResult;
    readonly onPasteAsync?: (
      text: string,
    ) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;
    readonly onText?: (text: string) => InputInteractionHandlerResult;
    readonly onTextAsync?: (
      text: string,
    ) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;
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
    onCommandAsync: overrides.onCommandAsync,
    onMouse: overrides.onMouse,
    onMouseAsync: overrides.onMouseAsync,
    onPaste:
      overrides.onPaste === undefined ? undefined : (event) => overrides.onPaste?.(event.text),
    onPasteAsync:
      overrides.onPasteAsync === undefined
        ? undefined
        : (event) => overrides.onPasteAsync?.(event.text),
    onText: overrides.onText === undefined ? undefined : (event) => overrides.onText?.(event.text),
    onTextAsync:
      overrides.onTextAsync === undefined
        ? undefined
        : (event) => overrides.onTextAsync?.(event.text),
  });
  return { commands, dispatcher, focus, host, seen };
}

function modalMouseFixture(
  overrides: Readonly<{
    readonly onCommand?: InputInteractionCommandHandler;
    readonly onCommandAsync?: InputInteractionAsyncCommandHandler;
  }> = {},
) {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  expect(
    dispatcher.registerTarget({
      nodeId: 1n,
      parentId: null,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }),
  ).toEqual({ ok: true, value: true });
  expect(
    dispatcher.registerTarget({
      nodeId: 10n,
      parentId: null,
      layer: "modal",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }),
  ).toEqual({ ok: true, value: true });
  expect(
    dispatcher.registerTarget({
      nodeId: 20n,
      parentId: 10n,
      layer: "modal",
      visible: true,
      pointerEvents: "auto",
      focusable: false,
      disabled: false,
    }),
  ).toEqual({ ok: true, value: true });
  expect(
    focus.replaceScopes([
      { id: "root", nodeIds: [1n] },
      { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" },
    ]),
  ).toEqual({
    ok: true,
    value: true,
  });
  expect(focus.pushModal("dialog")).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "dialog.submit",
      title: "submit dialog",
      source: "focused-component",
      targetId: 10n,
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }),
  ).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "background.help",
      title: "background help",
      source: "application",
      keyboardRoutes: [{ keys: [{ key: "?" }] }],
    }),
  ).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "dialog.close",
      title: "close dialog",
      source: "modal-scope",
      targetId: 20n,
      pointerRoutes: [
        { gesture: "activate", button: "primary" },
        { gesture: "context", button: "secondary" },
      ],
    }),
  ).toMatchObject({ ok: true });
  expect(
    hitTester.replace([
      {
        targetId: 10n,
        ownerId: 10n,
        rect: { column: 0, row: 0, width: 3, height: 2 },
        layer: "modal",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 20n,
        ownerId: 20n,
        rect: { column: 3, row: 0, width: 5, height: 2 },
        layer: "modal",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 8, row: 0, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toEqual({ ok: true, value: true });
  const gestures: string[] = [];
  for (const nodeId of [10n, 20n]) {
    expect(
      dispatcher.addListener(nodeId, "target", (event) => {
        if (event.input.kind === "pointer") {
          gestures.push(`${event.input.gesture}:${event.input.button}`);
        }
      }),
    ).toMatchObject({ ok: true });
  }
  const invocations: CommandInvocation[] = [];
  const host = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand:
      overrides.onCommand ??
      (overrides.onCommandAsync === undefined
        ? (invocation) => {
            invocations.push(invocation);
          }
        : undefined),
    onCommandAsync:
      overrides.onCommandAsync === undefined
        ? undefined
        : async (invocation) => {
            invocations.push(invocation);
            await overrides.onCommandAsync?.(invocation);
          },
  });
  return { focus, gestures, host, invocations };
}

function nestedModalMouseFixture() {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  const targets = [
    { nodeId: 1n, parentId: null, layer: "content" as const, focusable: true },
    { nodeId: 10n, parentId: null, layer: "modal" as const, focusable: true },
    { nodeId: 11n, parentId: 10n, layer: "modal" as const, focusable: false },
    { nodeId: 20n, parentId: 10n, layer: "modal" as const, focusable: true },
    { nodeId: 21n, parentId: 20n, layer: "modal" as const, focusable: false },
  ];
  for (const target of targets) {
    expect(
      dispatcher.registerTarget({
        ...target,
        visible: true,
        pointerEvents: "auto",
        disabled: false,
      }),
    ).toEqual({ ok: true, value: true });
  }
  expect(
    focus.replaceScopes([
      { id: "root", nodeIds: [1n] },
      { id: "lower", nodeIds: [10n], modal: true, parentId: "root" },
      { id: "upper", nodeIds: [20n], modal: true, parentId: "lower" },
    ]),
  ).toEqual({ ok: true, value: true });
  expect(focus.pushModal("lower")).toEqual({ ok: true, value: 1n });
  expect(focus.focus(10n)).toEqual({ ok: true, value: 10n });
  expect(focus.pushModal("upper")).toEqual({ ok: true, value: 10n });
  expect(focus.focus(20n)).toEqual({ ok: true, value: 20n });

  for (const [commandId, targetId] of [
    ["lower.backdrop", 11n],
    ["upper.submit", 20n],
    ["upper.backdrop", 21n],
  ] as const) {
    expect(
      commands.register({
        id: commandId,
        title: commandId,
        source: "modal-scope",
        targetId,
        pointerRoutes: [
          { gesture: "activate", button: "primary" },
          { gesture: "context", button: "secondary" },
        ],
      }),
    ).toMatchObject({ ok: true });
  }
  expect(
    hitTester.replace([
      {
        targetId: 10n,
        ownerId: 10n,
        rect: { column: 0, row: 0, width: 3, height: 2 },
        layer: "modal",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 11n,
        ownerId: 11n,
        rect: { column: 3, row: 0, width: 3, height: 2 },
        layer: "modal",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 20n,
        ownerId: 20n,
        rect: { column: 6, row: 0, width: 3, height: 2 },
        layer: "modal",
        paintOrder: 2,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 21n,
        ownerId: 21n,
        rect: { column: 9, row: 0, width: 3, height: 2 },
        layer: "modal",
        paintOrder: 3,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 12, row: 0, width: 3, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toEqual({ ok: true, value: true });

  const listenerCounts = new Map<bigint, number>(targets.map(({ nodeId }) => [nodeId, 0]));
  for (const { nodeId } of targets) {
    expect(
      dispatcher.addListener(nodeId, "target", () => {
        const count = listenerCounts.get(nodeId);
        if (count === undefined) throw new Error(`missing listener count for ${nodeId}`);
        listenerCounts.set(nodeId, count + 1);
      }),
    ).toMatchObject({ ok: true });
  }
  const invocations: CommandInvocation[] = [];
  const host = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand: (invocation) => {
      invocations.push(invocation);
    },
  });
  return { focus, host, invocations, listenerCounts };
}

function parse(input: string): readonly InputParserEvent[] {
  return new InputParser().feed(input, { atMs: 1 });
}

function firstEvent(events: readonly InputParserEvent[]): InputParserEvent {
  const event = events.at(0);
  if (event === undefined) throw new Error("input fixture did not produce an event");
  return event;
}

function compositeKeyEvent(value: string): InputParserEvent {
  return {
    type: "key",
    key: value,
    shiftedKey: value,
    baseLayoutKey: value,
    modifiers: [],
    eventType: "press",
    routeGeneration: "0",
  };
}

function mouseClick(button: "primary" | "secondary", column: number): readonly InputParserEvent[] {
  const code = button === "primary" ? 0 : 2;
  return parse(`${escape}[<${code};${column};1M${escape}[<${code};${column};1m`);
}

function mouseWheel(delta: -1 | 0 | 1, column = 3, row = 2): InputMouseEvent {
  return Object.freeze({
    type: "mouse" as const,
    action: "wheel" as const,
    button: "none" as const,
    column,
    row,
    delta,
    modifiers: Object.freeze([]),
    routeGeneration: "0",
  });
}

function recordWheelTrace(trace: string[], event: SyntheticInteractionEvent): void {
  if (event.kind === "wheel" && event.input.kind === "wheel") {
    trace.push(`wheel:${event.input.deltaRow}`);
  } else if (event.kind === "keyboard") {
    trace.push("keyboard");
  }
}

function recordWheelDelta(deltas: number[], event: SyntheticInteractionEvent): void {
  if (event.kind === "wheel" && event.input.kind === "wheel") deltas.push(event.input.deltaRow);
}

function receiptEventType(result: ReturnType<InputInteractionHost["dispatch"]>): string {
  return result.ok ? result.value.event.type : "error";
}

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("test fixture did not provide a value");
  return value;
}

function accessibilityFixture() {
  const result = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!result.ok) throw new Error(`unexpected accessibility error: ${result.error.code}`);
  return result.value;
}

function textInputHostFixture(
  onKey: (event: Extract<InputParserEvent, { type: "key" }>) => InputInteractionHandlerResult,
  onText: (event: Extract<InputParserEvent, { type: "text" }>) => InputInteractionHandlerResult,
  asynchronous: boolean,
) {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  for (const target of [
    { nodeId: 2n, focusable: true },
    { nodeId: 3n, focusable: true },
  ]) {
    expect(
      dispatcher.registerTarget({
        nodeId: target.nodeId,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: target.focusable,
        disabled: false,
      }),
    ).toEqual({ ok: true, value: true });
  }
  expect(focus.registerScope({ id: "main", nodeIds: [2n, 3n] })).toEqual({
    ok: true,
    value: true,
  });
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: 2n,
    fullResync: true,
    nodes: [
      {
        id: 2n,
        parentId: null,
        role: "textbox",
        name: "prompt",
        state: { checked: null, disabled: false, expanded: null, selected: false },
      },
      {
        id: 3n,
        parentId: null,
        role: "button",
        name: "other",
        state: { checked: null, disabled: false, expanded: null, selected: false },
      },
    ],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  const host = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onKey: asynchronous ? undefined : onKey,
    onKeyAsync: asynchronous ? (event) => Promise.resolve(onKey(event)) : undefined,
    onText: asynchronous ? undefined : onText,
    onTextAsync: asynchronous ? (event) => Promise.resolve(onText(event)) : undefined,
  });
  expect(
    host.replaceArtifacts({
      accessibility: accessibility.value,
      bindings: [],
      focusOrder: [2n, 3n],
      focusScopes: [{ id: "main", nodeIds: [2n, 3n] }],
      hitRegions: [],
      parents: [
        { childId: 2n, parentId: null },
        { childId: 3n, parentId: null },
      ],
      sceneRevision: "1",
      sessionGeneration: "1",
      targets: [
        {
          nodeId: 2n,
          parentId: null,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
        {
          nodeId: 3n,
          parentId: null,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
      ],
    }),
  ).toEqual({ ok: true, value: true });
  expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
  return { focus, host };
}

function preparedArtifact(
  result: ReturnType<InputInteractionHost["prepareArtifacts"]>,
): InputInteractionArtifactPreparation {
  if (!result.ok) throw new Error(result.error.received[0] ?? result.error.code);
  return result.value;
}

describe("SyTUI input interaction host", () => {
  it("pins synchronous Kitty associated text to the original focus", () => {
    const inserted: string[] = [];
    const { focus, host } = textInputHostFixture(
      () => {
        expect(focus.focus(3n)).toEqual({ ok: true, value: 3n });
        return false;
      },
      (event) => {
        inserted.push(event.text);
        return true;
      },
      false,
    );
    const event = firstEvent(parse(`${escape}[97;1:1;65:33u`));
    const result = host.dispatch(event);
    expect(result).toMatchObject({
      ok: true,
      value: {
        route: "text",
        handled: true,
        targetId: 2n,
      },
    });
    expect(inserted).toEqual(["A!"]);
    expect(focus.state.focusedNodeId).toBe(3n);
  });

  it("pins asynchronous Kitty associated text to the original focus", async () => {
    const inserted: string[] = [];
    const { focus, host } = textInputHostFixture(
      () => {
        expect(focus.focus(3n)).toEqual({ ok: true, value: 3n });
        return false;
      },
      (event) => {
        inserted.push(event.text);
        return true;
      },
      true,
    );
    const event = firstEvent(parse(`${escape}[97;1:1;65:33u`));
    const result = await host.dispatchAsync(event);
    expect(result).toMatchObject({
      ok: true,
      value: {
        route: "text",
        handled: true,
        targetId: 2n,
      },
    });
    expect(inserted).toEqual(["A!"]);
    expect(focus.state.focusedNodeId).toBe(3n);
  });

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

  it("routes rendered multi-stroke keyboard bindings through a bounded prefix", () => {
    const { commands, focus, host } = hostFixture();
    expect(
      commands.register({
        id: "palette.open",
        title: "open command palette",
        source: "application",
        targetId: 2n,
        keyboardRoutes: [{ keys: [{ key: "g" }, { key: "g" }] }],
      }),
    ).toMatchObject({ ok: true });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(host.dispatch(compositeKeyEvent("g"))).toMatchObject({
      ok: true,
      value: { handled: true, command: null },
    });
    expect(host.dispatch(compositeKeyEvent("g"))).toMatchObject({
      ok: true,
      value: {
        handled: true,
        command: { commandId: "palette.open", inputRoute: "keyboard" },
      },
    });
  });

  it("invokes one typed app handler for keyboard and pointer activations", () => {
    const calls: string[] = [];
    const { focus, host } = hostFixture({
      onCommand: (invocation) => {
        calls.push(`${invocation.commandId}:${invocation.inputRoute}`);
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(host.dispatch(firstEvent(parse("\r")))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(host.dispatchBatch(parse(`${escape}[<0;3;2M${escape}[<0;3;2m`))).toHaveLength(2);
    expect(calls).toEqual(["button.activate:keyboard", "button.activate:pointer"]);
  });

  it("awaits async command handlers before completing dispatch", async () => {
    const calls: string[] = [];
    const { focus, host } = hostFixture({
      onCommandAsync: async (invocation) => {
        await Promise.resolve();
        calls.push(invocation.inputRoute);
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const result = await host.dispatchAsync(firstEvent(parse("\r")));
    expect(result).toMatchObject({ ok: true, value: { handled: true } });
    expect(calls).toEqual(["keyboard"]);
  });

  it("does not invoke async-only handlers from synchronous dispatch", () => {
    let started = false;
    const { focus, host } = hostFixture({
      onCommandAsync: () => {
        started = true;
        return Promise.reject(new Error("must not start"));
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(host.dispatch(firstEvent(parse("\r")))).toMatchObject({
      ok: false,
      error: {
        code: "interaction-event-failed",
        operation: "interaction.input.command",
        received: ["an asynchronous command handler is configured"],
      },
    });
    expect(started).toBe(false);
  });

  it("awaits async text and paste handlers before completing dispatch", async () => {
    const calls: string[] = [];
    const { host } = hostFixture({
      onTextAsync: async (value) => {
        await Promise.resolve();
        calls.push(`text:${value}`);
      },
      onPasteAsync: async (value) => {
        await Promise.resolve();
        calls.push(`paste:${value}`);
      },
    });
    const text = { type: "text" as const, text: "typed", routeGeneration: "0" };
    const paste = { type: "paste" as const, text: "pasted", routeGeneration: "0" };
    await expect(host.dispatchAsync(text)).resolves.toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    await expect(host.dispatchAsync(paste)).resolves.toMatchObject({
      ok: true,
      value: { route: "paste", handled: true },
    });
    expect(calls).toEqual(["text:typed", "paste:pasted"]);
  });

  it("returns sanitized failures from rejected async handlers", async () => {
    const { focus, host } = hostFixture({
      onCommandAsync: async () => {
        await Promise.resolve();
        throw new Error("secret async state");
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const result = await host.dispatchAsync(firstEvent(parse("\r")));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "interaction-event-failed", redacted: true },
    });
    expect(JSON.stringify(result)).not.toContain("secret async state");
  });

  it("normalizes raw terminal arrows and tab to command vocabulary", () => {
    const { focus, host } = hostFixture();
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(host.dispatch(firstEvent(parse(`${escape}[B`)))).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "button.activate" } },
    });
    expect(host.dispatch(firstEvent(parse("\t")))).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "button.activate" } },
    });
  });

  it("routes a printable shortcut through commands for non-text targets", () => {
    const { focus, host } = hostFixture();
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(host.dispatch(firstEvent(parse("q")))).toMatchObject({
      ok: true,
      value: {
        route: "keyboard",
        handled: true,
        event: { type: "key", key: "q" },
        command: { commandId: "button.activate", inputRoute: "keyboard" },
      },
    });
  });

  it("keeps native IME commits on the text route for non-text targets", () => {
    const committed: string[] = [];
    const { focus, host } = hostFixture({
      onText: (value) => {
        committed.push(value);
        return true;
      },
    });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(
      host.dispatch({
        type: "text",
        text: "再入力",
        composition: "end",
        compositionCursor: 3,
        routeGeneration: "0",
      }),
    ).toMatchObject({
      ok: true,
      value: { route: "text", handled: true, keyboard: null },
    });
    expect(committed).toEqual(["再入力"]);
  });

  it("consumes Tab and Shift+Tab focus movement and Escape as cancellation", () => {
    const { focus, host } = textInputHostFixture(
      () => false,
      () => false,
      false,
    );
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });

    expect(
      host.dispatch({ type: "key", key: "tab", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({ ok: true, value: { handled: true } });
    expect(focus.state.focusedNodeId).toBe(3n);
    expect(host.dispatch(firstEvent(parse(`${escape}[1;2Z`)))).toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: true, event: { key: "previous" } },
    });
    focus.registerEscape({ id: "editor", kind: "editing" });
    expect(
      host.dispatch({ type: "key", key: "escape", modifiers: [], routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: true, command: null },
    });
    expect(focus.state.escapeIds).toEqual([]);
  });

  it("routes modified Tab and Escape chords to the custom key handler", () => {
    const seen: string[] = [];
    const { focus, host } = textInputHostFixture(
      (event) => {
        seen.push(`${event.key}:${event.modifiers.join(",")}`);
        return true;
      },
      () => false,
      false,
    );
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const chord = (key: string, modifier: "ctrl" | "alt" | "meta") =>
      host.dispatch({ type: "key", key, modifiers: [modifier], routeGeneration: "0" });
    chord("tab", "ctrl");
    chord("tab", "alt");
    chord("escape", "meta");

    expect(seen).toEqual(["tab:ctrl", "tab:alt", "escape:meta"]);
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

  it("dispatches drag and wheel command metadata through the parser-backed host", () => {
    const invocations: CommandInvocation[] = [];
    const { commands, host } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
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

    const dragResults = host.dispatchBatch(
      parse(`${escape}[<0;3;2M${escape}[<48;6;3M${escape}[<48;6;3m`),
    );
    expect(dragResults).toHaveLength(3);
    expect(dragResults[1]).toMatchObject({
      ok: true,
      value: {
        route: "pointer",
        handled: true,
        command: {
          commandId: "canvas.drag",
          gesture: "drag",
          pointer: {
            phase: "move",
            column: 5,
            row: 2,
            deltaColumn: 3,
            deltaRow: 1,
            modifiers: ["control"],
          },
        },
      },
    });

    const wheelResults = host.dispatchBatch(parse(`${escape}[<80;4;3M${escape}[<80;4;3M`));
    expect(wheelResults).toHaveLength(2);
    expect(wheelResults[0]).toMatchObject({
      ok: true,
      value: {
        route: "pointer",
        handled: true,
        command: {
          commandId: "canvas.scroll",
          gesture: "scroll",
          pointer: {
            phase: "wheel",
            column: 3,
            row: 2,
            deltaColumn: 0,
            deltaRow: -2,
            modifiers: ["control"],
          },
        },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "canvas.drag",
      "canvas.drag",
      "canvas.drag",
      "canvas.scroll",
    ]);
    expect(invocations.slice(0, 3).map((invocation) => invocation.pointer?.phase)).toEqual([
      "press",
      "move",
      "release",
    ]);
  });

  it("keeps drag and context ownership when motion or release omits the button", () => {
    const invocations: CommandInvocation[] = [];
    const { commands, host } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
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
      host.dispatch({
        type: "mouse",
        action: "press",
        button: "primary",
        column: 3,
        row: 1,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    ).toMatchObject({ ok: true });
    expect(
      host.dispatch({
        type: "mouse",
        action: "move",
        button: "none",
        column: 4,
        row: 2,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    ).toMatchObject({
      ok: true,
      value: {
        command: { commandId: "canvas.drag", button: "primary", gesture: "drag" },
      },
    });
    expect(
      host.dispatch({
        type: "mouse",
        action: "release",
        button: "none",
        column: 4,
        row: 2,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    ).toMatchObject({
      ok: true,
      value: {
        command: { commandId: "canvas.drag", button: "primary", gesture: "drag" },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "canvas.drag",
      "canvas.drag",
      "canvas.drag",
    ]);

    expect(
      commands.register({
        id: "button.context",
        title: "open button context",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "context", button: "secondary" }],
      }),
    ).toMatchObject({ ok: true });
    expect(
      host.dispatch({
        type: "mouse",
        action: "press",
        button: "secondary",
        column: 3,
        row: 1,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    ).toMatchObject({ ok: true });
    expect(
      host.dispatch({
        type: "mouse",
        action: "release",
        button: "none",
        column: 3,
        row: 1,
        delta: 0,
        modifiers: [],
        routeGeneration: "0",
      }),
    ).toMatchObject({
      ok: true,
      value: {
        command: { commandId: "button.context", button: "secondary", gesture: "context" },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "canvas.drag",
      "canvas.drag",
      "canvas.drag",
      "button.context",
    ]);
  });

  it("captures drag routes before leaving a divider or scroll hit region", () => {
    const invocations: CommandInvocation[] = [];
    const { commands, host } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    expect(
      commands.register({
        id: "split-pane.resize",
        title: "resize split pane",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });

    const results = host.dispatchBatch(
      parse(`${escape}[<0;3;2M${escape}[<32;40;20M${escape}[<32;40;20m`),
    );
    expect(results).toHaveLength(3);
    expect(results[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 2n,
        command: {
          commandId: "split-pane.resize",
          gesture: "drag",
          pointer: {
            phase: "move",
            column: 39,
            row: 19,
            deltaColumn: 37,
            deltaRow: 18,
            modifiers: [],
          },
        },
        pointer: { captured: true },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "split-pane.resize",
      "split-pane.resize",
      "split-pane.resize",
    ]);
  });

  it("forwards unclaimed mouse phases through the host and facade bridge", async () => {
    const seen: InputMouseEvent[] = [];
    const { host } = hostFixture({
      onMouse: (event) => {
        seen.push(event);
        return true;
      },
    });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;6;3M`)))).toMatchObject({
      ok: true,
      value: { handled: true, pointer: { ownerId: 2n, targetId: 2n }, targetId: 2n },
    });
    expect(
      host.dispatch({
        type: "mouse",
        action: "wheel",
        button: "none",
        column: 4,
        row: 2,
        delta: -1,
        modifiers: ["alt"],
        routeGeneration: "0",
      }),
    ).toMatchObject({ ok: true, value: { handled: true } });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ action: "move", column: 5, row: 2 });
    expect(seen[1]).toMatchObject({ action: "wheel", delta: -1, modifiers: ["alt"] });

    const asyncSeen: InputMouseEvent[] = [];
    const asyncFixture = hostFixture({
      onMouseAsync: (event) => {
        asyncSeen.push(event);
        return true;
      },
    });
    expect(
      await asyncFixture.host.dispatchAsync({
        type: "mouse",
        action: "wheel",
        button: "none",
        column: 4,
        row: 2,
        delta: 1,
        modifiers: ["ctrl", "shift"],
        routeGeneration: "0",
      }),
    ).toMatchObject({ ok: true, value: { handled: true } });
    expect(asyncSeen[0]).toMatchObject({ modifiers: ["ctrl", "shift"], delta: 1 });
  });

  it("forwards every coalesced wheel sample to fallback mouse handlers", async () => {
    const seen: InputMouseEvent[] = [];
    const fixture = hostFixture({
      onMouse: (event) => {
        seen.push(event);
        return true;
      },
    });
    const events = [mouseWheel(1), mouseWheel(1), mouseWheel(-1)];
    expect(fixture.host.dispatchBatch(events)).toHaveLength(events.length);
    expect(seen.map((event) => event.delta)).toEqual([1, 1, -1]);

    const asyncSeen: InputMouseEvent[] = [];
    const asyncFixture = hostFixture({
      onMouseAsync: (event) => {
        asyncSeen.push(event);
        return true;
      },
    });
    expect(await asyncFixture.host.dispatchBatchAsync(events)).toHaveLength(events.length);
    expect(asyncSeen.map((event) => event.delta)).toEqual([1, 1, -1]);
  });

  it("rejects zero-delta wheel samples before semantic dispatch", () => {
    const invocations: CommandInvocation[] = [];
    const seen: InputMouseEvent[] = [];
    const { commands, host } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
      onMouse: (event) => {
        seen.push(event);
        return true;
      },
    });
    expect(
      commands.register({
        id: "canvas.scroll",
        title: "scroll canvas",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "scroll", button: null }],
      }),
    ).toMatchObject({ ok: true });

    expect(host.dispatch(mouseWheel(0))).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null, command: null, pointer: null },
    });
    expect(invocations).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("does not dispatch drag before a press owns the pointer", () => {
    const invocations: CommandInvocation[] = [];
    const { commands, host, seen } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    expect(
      commands.register({
        id: "canvas.drag",
        title: "drag canvas",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });

    const move = firstEvent(parse(`${escape}[<32;6;3M`));
    expect(host.dispatch(move)).toMatchObject({
      ok: true,
      value: {
        route: "pointer",
        handled: true,
        targetId: 2n,
        command: null,
        pointer: { ownerId: 2n, targetId: 2n },
      },
    });
    expect(invocations).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("clears drag ownership after release and terminal focus loss", () => {
    const invocations: CommandInvocation[] = [];
    const { commands, host } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    expect(
      commands.register({
        id: "canvas.drag",
        title: "drag canvas",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });

    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2M`)))).toMatchObject({ ok: true });
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2m`)))).toMatchObject({
      ok: true,
      value: { pointer: { activated: true } },
    });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;6;3M`)))).toMatchObject({
      ok: true,
      value: {
        handled: false,
        targetId: 2n,
        command: null,
        pointer: { ownerId: 2n, targetId: 2n },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "canvas.drag",
      "canvas.drag",
    ]);

    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2M`)))).toMatchObject({ ok: true });
    expect(host.dispatch({ type: "focus", focused: false, routeGeneration: "0" })).toMatchObject({
      ok: true,
      value: { route: "focus", terminalFocused: false },
    });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;6;3M`)))).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 2n,
        command: null,
        pointer: { ownerId: 2n, targetId: 2n },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "canvas.drag",
      "canvas.drag",
      "canvas.drag",
      "canvas.drag",
    ]);
  });

  it("clears drag ownership when the input route generation changes", () => {
    const invocations: CommandInvocation[] = [];
    const { commands, host } = hostFixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    expect(
      commands.register({
        id: "canvas.drag",
        title: "drag canvas",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });

    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2M`)))).toMatchObject({ ok: true });
    expect(
      host.dispatch({ type: "key", key: "z", modifiers: [], routeGeneration: "next" }),
    ).toMatchObject({ ok: true });
    expect(
      host.dispatch({
        type: "mouse",
        action: "move",
        button: "primary",
        column: 5,
        row: 2,
        delta: 0,
        modifiers: [],
        routeGeneration: "next",
      }),
    ).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 2n,
        command: null,
        pointer: { ownerId: 2n, targetId: 2n },
      },
    });
    expect(invocations.map((invocation) => invocation.pointer?.phase)).toEqual(["press", "cancel"]);
  });

  it("coalesces equivalent wheel runs without reordering keyboard input", async () => {
    const { dispatcher, focus, host } = hostFixture();
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    const trace: string[] = [];
    expect(
      dispatcher.addListener(2n, "target", (event) => recordWheelTrace(trace, event)),
    ).toMatchObject({ ok: true });

    const events: readonly InputParserEvent[] = [
      mouseWheel(1),
      mouseWheel(1),
      mouseWheel(1),
      { type: "key", key: "q", modifiers: [], routeGeneration: "0" },
      mouseWheel(1),
      mouseWheel(1),
    ];
    const results = await host.dispatchBatchAsync(events);

    expect(results).toHaveLength(events.length);
    expect(trace).toEqual(["wheel:3", "keyboard", "wheel:2"]);
    expect(results.map(receiptEventType)).toEqual([
      "mouse",
      "mouse",
      "mouse",
      "key",
      "mouse",
      "mouse",
    ]);
  });

  it("bounds a same-direction wheel burst while retaining every receipt", () => {
    const { dispatcher, host } = hostFixture();
    const deltas: number[] = [];
    expect(
      dispatcher.addListener(2n, "target", (event) => recordWheelDelta(deltas, event)),
    ).toMatchObject({ ok: true });
    const events = Array.from({ length: 130 }, () => mouseWheel(1));

    const results = host.dispatchBatch(events);

    expect(results).toHaveLength(events.length);
    expect(deltas).toEqual([64, 64, 2]);
    expect(Math.max(...deltas)).toBeLessThanOrEqual(64);
    expect(deltas.reduce((total, delta) => total + delta, 0)).toBe(events.length);
  });

  it("does not coalesce direction changes or unauthorized modal wheel input", () => {
    const { host, listenerCounts } = nestedModalMouseFixture();
    const upper = host.dispatchBatch([
      mouseWheel(1, 7, 1),
      mouseWheel(-1, 7, 1),
      mouseWheel(1, 7, 1),
    ]);
    expect(upper).toHaveLength(3);
    expect(upper).toMatchObject([
      { ok: true, value: { targetId: 20n } },
      { ok: true, value: { targetId: 20n } },
      { ok: true, value: { targetId: 20n } },
    ]);
    expect(listenerCounts.get(20n)).toBe(3);

    const root = host.dispatchBatch([
      mouseWheel(1, 13, 1),
      mouseWheel(1, 13, 1),
      mouseWheel(1, 13, 1),
    ]);
    expect(root).toMatchObject([
      { ok: true, value: { targetId: null } },
      { ok: true, value: { targetId: null } },
      { ok: true, value: { targetId: null } },
    ]);
    expect(listenerCounts.get(1n)).toBe(0);
  });

  it("routes primary and secondary modal backdrop clicks without stealing interior focus", () => {
    const { focus, gestures, host, invocations } = modalMouseFixture();
    const primaryBackdrop = host.dispatchBatch(mouseClick("primary", 5));
    expect(primaryBackdrop[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        command: { commandId: "dialog.close" },
        pointer: { activated: true },
      },
    });
    const secondaryBackdrop = host.dispatchBatch(mouseClick("secondary", 5));
    expect(secondaryBackdrop[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        command: { commandId: "dialog.close" },
        pointer: { activated: true },
      },
    });
    const interior = host.dispatchBatch(mouseClick("primary", 2));
    expect(interior[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        command: { commandId: "dialog.submit" },
        pointer: { activated: true },
      },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "dialog.close",
      "dialog.close",
      "dialog.submit",
    ]);
    expect(gestures).toEqual([
      "activate:primary",
      "activate:primary",
      "context:secondary",
      "context:secondary",
      "activate:primary",
      "activate:primary",
    ]);
    expect(focus.state.focusedNodeId).toBe(10n);
  });

  it("keeps secondary modal backdrop routing in async dispatch", async () => {
    const { focus, gestures, host, invocations } = modalMouseFixture({
      onCommandAsync: async () => {
        await Promise.resolve();
      },
    });
    const primaryBackdrop = await host.dispatchBatchAsync(mouseClick("primary", 5));
    expect(primaryBackdrop[1]).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "dialog.close" } },
    });
    const secondaryBackdrop = await host.dispatchBatchAsync(mouseClick("secondary", 5));
    expect(secondaryBackdrop[1]).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "dialog.close" } },
    });
    const interior = await host.dispatchBatchAsync(mouseClick("primary", 2));
    expect(interior[1]).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "dialog.submit" } },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "dialog.close",
      "dialog.close",
      "dialog.submit",
    ]);
    expect(gestures).toEqual([
      "activate:primary",
      "activate:primary",
      "context:secondary",
      "context:secondary",
      "activate:primary",
      "activate:primary",
    ]);
    expect(focus.state.focusedNodeId).toBe(10n);
  });

  it("authorizes only the top nested modal tree and keeps lower and root targets inert", () => {
    const { focus, host, invocations, listenerCounts } = nestedModalMouseFixture();

    const lowerPanel = host.dispatchBatch(mouseClick("primary", 1));
    const lowerBackdrop = host.dispatchBatch(mouseClick("primary", 4));
    expect(lowerPanel[1]).toMatchObject({
      ok: true,
      value: { handled: false, targetId: null, command: null },
    });
    expect(lowerBackdrop[1]).toMatchObject({
      ok: true,
      value: { handled: false, targetId: null, command: null },
    });

    const upperBackdropPrimary = host.dispatchBatch(mouseClick("primary", 10));
    const upperBackdropSecondary = host.dispatchBatch(mouseClick("secondary", 10));
    const upperPanel = host.dispatchBatch(mouseClick("primary", 7));
    const root = host.dispatchBatch(mouseClick("primary", 13));
    expect(upperBackdropPrimary[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 21n,
        command: { commandId: "upper.backdrop" },
      },
    });
    expect(upperBackdropSecondary[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 21n,
        command: { commandId: "upper.backdrop" },
      },
    });
    expect(upperPanel[1]).toMatchObject({
      ok: true,
      value: {
        handled: true,
        targetId: 20n,
        command: { commandId: "upper.submit" },
      },
    });
    expect(root[1]).toMatchObject({
      ok: true,
      value: { handled: false, targetId: null, command: null },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toEqual([
      "upper.backdrop",
      "upper.backdrop",
      "upper.submit",
    ]);
    expect([...listenerCounts.entries()]).toEqual([
      [1n, 0],
      [10n, 0],
      [11n, 0],
      [20n, 2],
      [21n, 4],
    ]);
    expect(focus.state.focusedNodeId).toBe(20n);
  });

  it("rejects a lower modal target paired with an active upper owner", () => {
    const { host, invocations, listenerCounts } = nestedModalMouseFixture();
    expect(
      host.replaceArtifacts({
        hitRegions: [
          {
            targetId: 11n,
            ownerId: 20n,
            rect: { column: 0, row: 0, width: 3, height: 2 },
            layer: "modal",
            paintOrder: 4,
            visible: true,
            pointerEvents: "auto",
          },
        ],
      }),
    ).toEqual({ ok: true, value: true });

    expect(host.dispatchBatch(mouseClick("primary", 1))).toMatchObject([
      { ok: true, value: { targetId: null, pointer: { targetId: null } } },
      { ok: true, value: { targetId: null, command: null } },
    ]);
    expect(invocations).toEqual([]);
    expect(listenerCounts.get(11n)).toBe(0);
  });

  it("rejects pointer capture of a lower modal target while an upper modal is active", () => {
    const { host, listenerCounts } = nestedModalMouseFixture();
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;10;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: 21n, pointer: { captured: false } },
    });
    expect(host.capturePointer(11n)).toMatchObject({
      ok: false,
      error: { operation: "interaction.pointer.capture" },
    });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;4;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: null, pointer: { captured: false } },
    });
    expect(listenerCounts.get(11n)).toBe(0);
  });

  it("authorizes a non-focusable top-modal backdrop but not lower capture targets", () => {
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const targets = [
      {
        nodeId: 1n,
        parentId: null,
        layer: "content" as const,
        focusable: true,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 10n,
        parentId: null,
        layer: "modal" as const,
        focusable: false,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 11n,
        parentId: 10n,
        layer: "modal" as const,
        focusable: false,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 12n,
        parentId: 10n,
        layer: "modal" as const,
        focusable: true,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 20n,
        parentId: 10n,
        layer: "modal" as const,
        focusable: false,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 21n,
        parentId: 20n,
        layer: "modal" as const,
        focusable: false,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
      {
        nodeId: 22n,
        parentId: 20n,
        layer: "modal" as const,
        focusable: true,
        visible: true,
        pointerEvents: "auto" as const,
        disabled: false,
      },
    ];
    for (const target of targets) {
      expect(
        dispatcher.registerTarget({
          ...target,
          disabled: false,
          pointerEvents: "auto",
          visible: true,
        }),
      ).toEqual({ ok: true, value: true });
    }
    const focusScopes = [
      { id: "root", nodeIds: [1n] },
      { id: "lower", modal: true, nodeIds: [12n], parentId: "root" },
      { id: "upper", modal: true, nodeIds: [22n], parentId: "lower" },
    ] as const;
    expect(focus.replaceScopes(focusScopes)).toEqual({ ok: true, value: true });
    expect(focus.pushModal("lower")).toEqual({ ok: true, value: 1n });
    expect(focus.focus(12n)).toEqual({ ok: true, value: 12n });
    expect(focus.pushModal("upper")).toEqual({ ok: true, value: 12n });
    expect(focus.focus(22n)).toEqual({ ok: true, value: 22n });
    const scopes: PointerAuthorizationScopes = { focusScopes, targets };

    expect(isPointerTargetAllowed(focus, dispatcher, 21n, 20n, scopes)).toBe(true);
    expect(isPointerTargetAllowed(focus, dispatcher, 22n, 20n, scopes)).toBe(true);
    expect(isPointerTargetAllowed(focus, dispatcher, 11n, 10n, scopes)).toBe(false);
    expect(isPointerTargetAllowed(focus, dispatcher, 12n, 12n, scopes)).toBe(false);
    expect(isPointerTargetAllowed(focus, dispatcher, 1n, 1n, scopes)).toBe(false);
    expect(isPointerTargetAllowed(focus, dispatcher, 11n, 20n, scopes)).toBe(false);

    const interactionTargets = targets.map((target) => ({
      ...target,
      disabled: false,
      pointerEvents: "auto" as const,
      visible: true,
    }));
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher,
      focus,
      hitTester: new HitTester(),
    });
    expect(
      host.replaceArtifacts({
        accessibility: accessibilityFixture(),
        bindings: [],
        focusOrder: [1n, 12n, 22n],
        focusScopes,
        hitRegions: [
          {
            targetId: 21n,
            ownerId: 21n,
            rect: { column: 0, row: 0, width: 2, height: 1 },
            layer: "modal",
            paintOrder: 2,
            visible: true,
            pointerEvents: "auto",
          },
          {
            targetId: 11n,
            ownerId: 11n,
            rect: { column: 2, row: 0, width: 2, height: 1 },
            layer: "modal",
            paintOrder: 1,
            visible: true,
            pointerEvents: "auto",
          },
        ],
        parents: interactionTargets.map(({ nodeId, parentId }) => ({
          childId: nodeId,
          parentId,
        })),
        sceneRevision: "1",
        sessionGeneration: "1",
        targets: interactionTargets,
      }),
    ).toEqual({ ok: true, value: true });
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;1;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: 21n, pointer: { captured: false } },
    });
    expect(host.capturePointer(11n)).toMatchObject({
      error: { operation: "interaction.pointer.capture" },
      ok: false,
    });
    expect(host.capturePointer(21n)).toEqual({ ok: true, value: true });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;8;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: 21n, pointer: { captured: true } },
    });
    expect(focus.popModal()).toEqual({ ok: true, value: 12n });
    expect(isPointerTargetAllowed(focus, dispatcher, 11n, 10n, scopes)).toBe(true);
    expect(isPointerTargetAllowed(focus, dispatcher, 21n, 20n, scopes)).toBe(false);
  });

  it("keeps a captured top-modal pointer alive until the modal closes", () => {
    const { focus, host, listenerCounts } = nestedModalMouseFixture();
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;7;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: 20n, pointer: { captured: false } },
    });
    expect(host.capturePointer(20n)).toEqual({ ok: true, value: true });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;13;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: 20n, pointer: { captured: true } },
    });
    expect(focus.popModal()).toEqual({ ok: true, value: 10n });
    expect(host.dispatch(firstEvent(parse(`${escape}[<32;13;1M`)))).toMatchObject({
      ok: true,
      value: { targetId: null, pointer: { captured: false } },
    });
    expect([...listenerCounts.entries()]).toEqual([
      [1n, 0],
      [10n, 0],
      [11n, 0],
      [20n, 2],
      [21n, 0],
    ]);
  });

  it("keeps background pointer and keyboard input inert while a modal is active", () => {
    const { focus, host, invocations } = modalMouseFixture();
    const background = host.dispatchBatch(mouseClick("primary", 9));
    expect(background[0]).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null },
    });
    expect(background[1]).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null, command: null },
    });
    expect(host.dispatch(firstEvent(parse("?")))).toMatchObject({
      ok: true,
      value: { handled: false, command: null },
    });
    expect(invocations).toEqual([]);
    expect(focus.state.focusedNodeId).toBe(10n);
  });

  it("does not dispatch stale mouse regions for disabled targets", () => {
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
        disabled: true,
      }),
    ).toEqual({ ok: true, value: true });
    expect(focus.registerScope({ id: "main", nodeIds: [2n] })).toEqual({
      ok: true,
      value: true,
    });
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
    ).toEqual({ ok: true, value: true });
    const seen: string[] = [];
    expect(dispatcher.addListener(2n, "target", (event) => seen.push(event.kind)).ok).toBe(true);
    const host = new InputInteractionHost({ commands, dispatcher, focus, hitTester });

    const results = host.dispatchBatch(parse(`${escape}[<0;3;2M${escape}[<0;3;2m`));
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null },
    });
    expect(results[1]).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null, command: null },
    });
    expect(seen).toEqual([]);
  });

  it("does not focus an enabled owner through a disabled child target", () => {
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
    ).toEqual({ ok: true, value: true });
    expect(
      dispatcher.registerTarget({
        nodeId: 3n,
        parentId: 2n,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: false,
        disabled: true,
      }),
    ).toEqual({ ok: true, value: true });
    expect(focus.registerScope({ id: "main", nodeIds: [2n] })).toEqual({
      ok: true,
      value: true,
    });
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
      hitTester.replace([
        {
          targetId: 3n,
          ownerId: 2n,
          rect: { column: 2, row: 1, width: 4, height: 2 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toEqual({ ok: true, value: true });
    const host = new InputInteractionHost({ commands, dispatcher, focus, hitTester });

    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2M`)))).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null, pointer: { targetId: null } },
    });
    expect(focus.state.focusedNodeId).toBeNull();
  });

  it("activates a nested text target through its button owner", () => {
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
    ).toEqual({ ok: true, value: true });
    expect(
      dispatcher.registerTarget({
        nodeId: 3n,
        parentId: 2n,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: false,
        disabled: false,
      }),
    ).toEqual({ ok: true, value: true });
    expect(focus.registerScope({ id: "main", nodeIds: [2n] })).toEqual({
      ok: true,
      value: true,
    });
    expect(
      commands.register({
        id: "button.activate",
        title: "activate button",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ).toEqual({ ok: true, value: { commandId: "button.activate", bindingCount: 1 } });
    expect(
      hitTester.replace([
        {
          targetId: 3n,
          ownerId: 2n,
          rect: { column: 2, row: 1, width: 4, height: 2 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toEqual({ ok: true, value: true });

    const bubbledTargets: bigint[] = [];
    const targetEvents: bigint[] = [];
    expect(
      dispatcher.addListener(2n, "bubble", (event) => bubbledTargets.push(event.targetId)),
    ).toMatchObject({ ok: true });
    expect(
      dispatcher.addListener(3n, "target", (event) => targetEvents.push(event.targetId)),
    ).toMatchObject({ ok: true });
    const invocations: CommandInvocation[] = [];
    const host = new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    expect(
      host.replaceArtifacts({
        accessibility: accessibilityFixture(),
        bindings: [
          {
            id: "button.activate",
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
            source: "focused-component",
            targetId: 2n,
            title: "activate button",
          },
        ],
        focusOrder: [2n],
        focusScopes: [{ id: "main", nodeIds: [2n] }],
        hitRegions: [
          {
            targetId: 3n,
            ownerId: 2n,
            rect: { column: 2, row: 1, width: 4, height: 2 },
            layer: "content",
            paintOrder: 0,
            visible: true,
            pointerEvents: "auto",
          },
        ],
        parents: [
          { childId: 2n, parentId: null },
          { childId: 3n, parentId: 2n },
        ],
        sceneRevision: "1",
        sessionGeneration: "1",
        targets: [
          {
            nodeId: 2n,
            parentId: null,
            layer: "content",
            visible: true,
            pointerEvents: "auto",
            focusable: true,
            disabled: false,
          },
          {
            nodeId: 3n,
            parentId: 2n,
            layer: "content",
            visible: true,
            pointerEvents: "auto",
            focusable: false,
            disabled: false,
          },
        ],
      }),
    ).toEqual({ ok: true, value: true });

    const results = host.dispatchBatch(parse(`${escape}[<0;3;2M${escape}[<0;3;2m`));
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      ok: true,
      value: { targetId: 3n, pointer: { ownerId: 2n, activated: false } },
    });
    expect(results[1]).toMatchObject({
      ok: true,
      value: {
        targetId: 3n,
        handled: true,
        command: { commandId: "button.activate", inputRoute: "pointer", targetId: 2n },
        pointer: { ownerId: 2n, activated: true },
      },
    });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(invocations.map((invocation) => invocation.targetId)).toEqual([2n]);
    expect(targetEvents).toEqual([3n, 3n]);
    expect(bubbledTargets).toEqual([3n, 3n]);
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

  it("replaces hit artifacts without losing press state or focus", () => {
    const { focus, host } = hostFixture();
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2M`)))).toMatchObject({
      ok: true,
      value: { targetId: 2n },
    });
    expect(
      host.replaceArtifacts({
        hitRegions: [
          {
            targetId: 2n,
            ownerId: 2n,
            rect: { column: 8, row: 1, width: 4, height: 2 },
            layer: "content",
            paintOrder: 1,
            visible: true,
            pointerEvents: "auto",
          },
        ],
      }),
    ).toEqual({ ok: true, value: true });
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;9;2m`)))).toMatchObject({
      ok: true,
      value: { targetId: 2n, pointer: { activated: true } },
    });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("keeps text, resize, and terminal focus deterministic without swallowing errors", () => {
    const text: string[] = [];
    const { host } = hostFixture({
      onText: (value) => {
        text.push(value);
      },
    });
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
      focusedNodeId: null,
      terminalFocused: false,
      viewport: { columns: 80, rows: 24 },
    });
  });

  it("keeps non-printable text out of keyboard shortcut routing", () => {
    const text: string[] = [];
    const { host } = hostFixture({
      onText: (value) => {
        text.push(value);
      },
    });
    expect(host.dispatch({ type: "text", text: "\u007f", routeGeneration: "0" })).toMatchObject({
      ok: true,
      value: { route: "text", handled: true, command: null, keyboard: null },
    });
    expect(text).toEqual(["\u007f"]);
  });

  it("preflights artifacts against live limits and a non-default focus root", () => {
    const commands = new CommandRegistry({ maxBindings: 1, maxCommands: 1 });
    const dispatcher = new EventDispatcher({ maxTargets: 1 });
    const focus = new FocusManager({ maxScopes: 1, rootScopeId: "app-root" });
    const hitTester = new HitTester({ maxRegions: 1 });
    const host = new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
    });
    const valid: InputInteractionArtifactSnapshot = {
      accessibility: accessibilityFixture(),
      bindings: [
        {
          id: "one",
          keyboardRoutes: [{ keys: [{ key: "a" }] }],
          source: "application",
          targetId: 1n,
          title: "one",
        },
      ],
      focusOrder: [1n],
      focusScopes: [{ id: "app-root", nodeIds: [1n] }],
      hitRegions: [
        {
          layer: "content",
          ownerId: 1n,
          paintOrder: 0,
          pointerEvents: "auto",
          rect: { column: 0, row: 0, width: 1, height: 1 },
          targetId: 1n,
          visible: true,
        },
      ],
      parents: [{ childId: 1n, parentId: null }],
      sceneRevision: "1",
      sessionGeneration: "1",
      targets: [
        {
          disabled: false,
          focusable: true,
          layer: "content",
          nodeId: 1n,
          parentId: null,
          pointerEvents: "auto",
          visible: true,
        },
      ],
    };
    expect(host.prepareArtifacts(valid)).toMatchObject({ ok: true });
    const first = preparedArtifact(host.prepareArtifacts(valid));
    const second = preparedArtifact(
      host.prepareArtifacts({
        ...valid,
        accessibility: { ...valid.accessibility, revision: "2" },
        sceneRevision: "2",
      }),
    );
    expect(host.commitArtifacts(second)).toEqual({ ok: true, value: true });
    expect(host.commitArtifacts(first)).toMatchObject({
      ok: false,
      error: { operation: "interaction.artifacts.commit" },
    });
    const delayedInput = {
      ...valid,
      bindings: [...valid.bindings],
      focusOrder: [...valid.focusOrder],
      focusScopes: [...valid.focusScopes],
      hitRegions: [...valid.hitRegions],
      parents: [...valid.parents],
      targets: [...valid.targets],
    };
    const delayed = preparedArtifact(host.prepareArtifacts(delayedInput));
    Object.assign(required(delayedInput.bindings.at(0)), { title: "mutated after prepare" });
    delayedInput.bindings.push({
      id: "late",
      keyboardRoutes: [{ keys: [{ key: "b" }] }],
      source: "application",
      targetId: 1n,
      title: "late",
    });
    expect(host.commitArtifacts(delayed)).toEqual({ ok: true, value: true });
    expect(host.artifacts).toMatchObject({
      bindings: [{ id: "one", title: "one" }],
    });
    expect(Object.isFrozen(host.artifacts)).toBe(true);
    expect(Object.isFrozen(host.artifacts?.bindings)).toBe(true);
    expect(Object.isFrozen(host.artifacts?.bindings.at(0))).toBe(true);
    expect(
      host.prepareArtifacts({
        ...valid,
        bindings: [
          ...valid.bindings,
          {
            id: "two",
            keyboardRoutes: [{ keys: [{ key: "b" }] }],
            source: "application",
            targetId: 1n,
            title: "two",
          },
        ],
      }),
    ).toMatchObject({ ok: false, error: { code: "interaction-limit-exceeded" } });
  });

  it("rejects reversed hit ownership during complete artifact admission", () => {
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    const invalid: InputInteractionArtifactSnapshot = {
      accessibility: accessibilityFixture(),
      bindings: [],
      focusOrder: [],
      focusScopes: [
        { id: "root", nodeIds: [] },
        { id: "lower", nodeIds: [10n], modal: true, parentId: "root" },
        { id: "upper", nodeIds: [20n], modal: true, parentId: "lower" },
      ],
      hitRegions: [
        {
          targetId: 11n,
          ownerId: 20n,
          rect: { column: 0, row: 0, width: 3, height: 2 },
          layer: "modal",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ],
      parents: [
        { childId: 10n, parentId: null },
        { childId: 11n, parentId: 10n },
        { childId: 20n, parentId: 10n },
      ],
      sceneRevision: "1",
      sessionGeneration: "1",
      targets: [
        {
          nodeId: 10n,
          parentId: null,
          layer: "modal",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
        {
          nodeId: 11n,
          parentId: 10n,
          layer: "modal",
          visible: true,
          pointerEvents: "auto",
          focusable: false,
          disabled: false,
        },
        {
          nodeId: 20n,
          parentId: 10n,
          layer: "modal",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
      ],
    };
    expect(host.prepareArtifacts(invalid)).toMatchObject({
      ok: false,
      error: {
        code: "interaction-hit-test-invalid",
        operation: "interaction.artifacts.hit-regions",
      },
    });
  });
});
