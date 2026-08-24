import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  CompositeKeyRouter,
  DEFAULT_COMPOSITE_TIMEOUT_MS,
  EventDispatcher,
  FocusManager,
  HitTester,
  KeyboardRouter,
  MAX_COMPOSITE_TIMEOUT_MS,
  MAX_INTERACTION_COMMANDS,
  PointerRouter,
  normalizeKeyStroke,
  type CommandContext,
  type CommandInvocation,
  type InteractionInput,
} from "../src/index.ts";
import { inspectKeymap } from "../src/interaction-keymap.ts";
import type { StoredCommand } from "../src/interaction-shared.ts";

const context: CommandContext = {
  focusedNodeId: 2n,
  modalScopeId: null,
  selectedNodeIds: [],
  inputRoute: "keyboard",
};

function stroke(name: string, modifiers: readonly ("alt" | "control" | "meta" | "shift")[] = []) {
  return { key: name, modifiers };
}

function pointerTarget(
  nodeId: bigint,
  parentId: bigint | null,
  disabled = false,
): {
  readonly nodeId: bigint;
  readonly parentId: bigint | null;
  readonly layer: "content";
  readonly visible: true;
  readonly pointerEvents: "auto";
  readonly focusable: true;
  readonly disabled: boolean;
} {
  return {
    nodeId,
    parentId,
    layer: "content",
    visible: true,
    pointerEvents: "auto",
    focusable: true,
    disabled,
  };
}

function requireInvocation(result: ReturnType<CommandRegistry["dispatch"]>): CommandInvocation {
  if (!result.ok) throw new Error(`unexpected command dispatch failure: ${result.error.code}`);
  return result.value;
}

describe("SyTUI interaction kernel", () => {
  it("normalizes terminal key aliases before matching routes", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "navigation.next",
        title: "next item",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("ArrowDown")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "navigation.tab",
        title: "next field",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("Tab")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.dispatch({ kind: "keyboard", sequence: [stroke("down")] }, context),
    ).toMatchObject({ ok: true, value: { commandId: "navigation.next" } });
    expect(
      registry.dispatch({ kind: "keyboard", sequence: [stroke("tab")] }, context),
    ).toMatchObject({ ok: true, value: { commandId: "navigation.tab" } });
  });

  it("canonicalizes macOS command and option modifier aliases", () => {
    const commandStroke = { key: "k", modifiers: ["meta" as const] };
    const optionStroke = { key: "p", modifiers: ["alt" as const] };
    Object.defineProperty(commandStroke.modifiers, 0, { value: "command" });
    Object.defineProperty(optionStroke.modifiers, 0, { value: "option" });
    expect(normalizeKeyStroke(commandStroke)).toMatchObject({
      ok: true,
      value: { key: "k", modifiers: ["meta"] },
    });
    expect(normalizeKeyStroke(optionStroke)).toMatchObject({
      ok: true,
      value: { key: "p", modifiers: ["alt"] },
    });
  });

  it("carries an immutable normalized keyboard match through the invocation", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "navigation.next",
        title: "next item",
        source: "application",
        keyboardRoutes: [
          {
            keys: [stroke("ArrowDown", ["shift"]), stroke("Enter", ["control"])],
          },
        ],
      }).ok,
    ).toBe(true);
    const sequence = [stroke("ArrowDown", ["shift"]), stroke("Return", ["control"])];
    const result = registry.dispatch({ kind: "keyboard", sequence, targetId: 2n }, context);

    expect(result).toMatchObject({
      ok: true,
      value: {
        commandId: "navigation.next",
        inputRoute: "keyboard",
        key: "enter",
        modifiers: ["control"],
        sequence: [
          { key: "down", modifiers: ["shift"] },
          { key: "enter", modifiers: ["control"] },
        ],
      },
    });
    const invocation = requireInvocation(result);
    expect(Object.isFrozen(invocation)).toBe(true);
    expect(Object.isFrozen(invocation.sequence)).toBe(true);
    expect(Object.isFrozen(invocation.sequence?.[0])).toBe(true);
    expect(Object.isFrozen(invocation.modifiers)).toBe(true);
    expect(invocation.sequence).not.toBe(sequence);
  });

  it("carries an immutable pointer gesture and button through the invocation", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "menu.open",
        title: "open menu",
        source: "application",
        pointerRoutes: [{ gesture: "context", button: "secondary" }],
      }).ok,
    ).toBe(true);

    const result = registry.dispatch(
      { kind: "pointer", gesture: "context", button: "secondary", targetId: 2n },
      { ...context, inputRoute: "pointer" },
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        button: "secondary",
        commandId: "menu.open",
        gesture: "context",
        inputRoute: "pointer",
      },
    });
    expect(Object.isFrozen(requireInvocation(result))).toBe(true);
  });

  it("carries bounded pointer phase, coordinates, deltas, and modifiers", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "canvas.drag",
        title: "drag canvas",
        source: "application",
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }).ok,
    ).toBe(true);

    const result = registry.dispatch(
      {
        kind: "pointer",
        gesture: "drag",
        button: "primary",
        targetId: 2n,
        pointer: {
          phase: "move",
          column: 12,
          row: 7,
          deltaColumn: 2,
          deltaRow: -1,
          modifiers: ["control"],
        },
      },
      { ...context, inputRoute: "pointer" },
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        commandId: "canvas.drag",
        inputRoute: "pointer",
        modifiers: ["control"],
        pointer: {
          phase: "move",
          column: 12,
          row: 7,
          deltaColumn: 2,
          deltaRow: -1,
          modifiers: ["control"],
        },
      },
    });
    const invocation = requireInvocation(result);
    expect(Object.isFrozen(invocation)).toBe(true);
    expect(Object.isFrozen(invocation.pointer)).toBe(true);
    expect(Object.isFrozen(invocation.pointer?.modifiers)).toBe(true);
  });

  it("rejects unbounded pointer metadata before route matching", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "canvas.scroll",
        title: "scroll canvas",
        source: "application",
        pointerRoutes: [{ gesture: "scroll" }],
      }).ok,
    ).toBe(true);

    expect(
      registry.dispatch(
        {
          kind: "pointer",
          gesture: "scroll",
          button: null,
          pointer: {
            phase: "wheel",
            column: 1_000_001,
            row: 1,
            deltaColumn: 0,
            deltaRow: 1,
            modifiers: [],
          },
        },
        { ...context, inputRoute: "pointer" },
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "interaction-command-invalid", operation: "interaction.command.pointer" },
    });
  });

  it("allows equal routes for distinct target and context domains", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "left.activate",
        title: "activate left",
        source: "focused-component",
        targetId: 1n,
        keyboardRoutes: [{ keys: [stroke("enter")] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "right.activate",
        title: "activate right",
        source: "focused-component",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("enter")] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);
    expect(registry.diagnostics()).toEqual([]);
    expect(
      registry.register({
        id: "editor.activate",
        title: "activate editor",
        source: "focused-component",
        targetId: 1n,
        contextDomain: "editor",
        keyboardRoutes: [{ keys: [stroke("escape")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "palette.activate",
        title: "activate palette",
        source: "focused-component",
        targetId: 1n,
        contextDomain: "palette",
        keyboardRoutes: [{ keys: [stroke("escape")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "editor.other",
        title: "activate editor twice",
        source: "focused-component",
        targetId: 1n,
        contextDomain: "editor",
        keyboardRoutes: [{ keys: [stroke("escape")] }],
      }),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-conflict" } });

    expect(
      registry.dispatch(
        { kind: "keyboard", sequence: [stroke("enter")], targetId: 1n },
        { ...context, focusedNodeId: 1n },
      ),
    ).toMatchObject({ ok: true, value: { commandId: "left.activate", targetId: 1n } });
    expect(
      registry.dispatch(
        { kind: "pointer", gesture: "activate", button: "primary", targetId: 2n },
        { ...context, focusedNodeId: 2n, inputRoute: "pointer" },
      ),
    ).toMatchObject({ ok: true, value: { commandId: "right.activate", targetId: 2n } });
  });

  it("keeps an explicit no-target route separate from target-specific routes", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "global.activate",
        title: "activate globally",
        source: "focused-component",
        targetId: null,
        keyboardRoutes: [{ keys: [stroke("enter")] }],
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register({
        id: "button.activate",
        title: "activate button",
        source: "focused-component",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("enter")] }],
      }),
    ).toMatchObject({ ok: true });
    expect(registry.diagnostics()).toEqual([]);
    expect(
      registry.dispatch(
        { kind: "keyboard", sequence: [stroke("enter")], targetId: 2n },
        { ...context, focusedNodeId: 2n },
      ),
    ).toMatchObject({ ok: true, value: { commandId: "button.activate", targetId: 2n } });
    expect(
      registry.dispatch(
        { kind: "keyboard", sequence: [stroke("enter")], targetId: null },
        { ...context, focusedNodeId: null },
      ),
    ).toMatchObject({ ok: true, value: { commandId: "global.activate", targetId: null } });
  });

  it("redacts thrown listener messages in interaction errors", () => {
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(
      dispatcher.addListener(1n, "target", () => {
        throw new Error("secret");
      }).ok,
    ).toBe(true);
    const result = dispatcher.dispatch(1n, { kind: "programmatic", commandId: "test" });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "interaction-event-failed", redacted: true },
    });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("routes a focused key and leaves an unmatched key unhandled", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(focus.registerScope({ id: "main", nodeIds: [2n] }).ok).toBe(true);
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(
      registry.register({
        id: "button.activate",
        title: "activate button",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("enter")] }],
      }).ok,
    ).toBe(true);
    const router = new KeyboardRouter(registry, dispatcher);
    const received: string[] = [];
    expect(
      dispatcher.addListener(2n, "target", (event) => received.push(event.kind)),
    ).toMatchObject({ ok: true });

    const handled = router.dispatch(
      { kind: "keyboard", sequence: [stroke("enter")] },
      { ...context, focusedNodeId: 2n },
    );
    expect(handled).toMatchObject({
      ok: true,
      value: { handled: true, targetId: 2n, command: { commandId: "button.activate" } },
    });
    expect(received).toEqual(["keyboard"]);
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("escape")] },
        { ...context, focusedNodeId: 2n },
      ),
    ).toMatchObject({ ok: true, value: { handled: false, command: null, event: null } });
  });

  it("does not route keyboard input to a disabled focused target", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    expect(dispatcher.registerTarget(pointerTarget(2n, null, true)).ok).toBe(true);
    expect(focus.registerScope({ id: "main", nodeIds: [2n] }).ok).toBe(true);
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(
      registry.register({
        id: "button.activate",
        title: "activate button",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("enter")] }],
      }).ok,
    ).toBe(true);
    const received: string[] = [];
    expect(dispatcher.addListener(2n, "target", (event) => received.push(event.kind)).ok).toBe(
      true,
    );

    const result = new KeyboardRouter(registry, dispatcher).dispatch(
      { kind: "keyboard", sequence: [stroke("enter")] },
      { ...context, focusedNodeId: 2n },
    );
    expect(result).toEqual({
      ok: true,
      value: { targetId: 2n, command: null, event: null, handled: false },
    });
    expect(received).toEqual([]);
  });

  it("uses one command registry with deterministic precedence and conflict diagnostics", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "app.open",
        title: "open",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("Enter")] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "modal.open",
        title: "open modal",
        source: "modal-scope",
        keyboardRoutes: [{ keys: [stroke("Enter")] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);

    const selected = registry.dispatch({ kind: "keyboard", sequence: [stroke("Enter")] }, context);
    expect(selected).toMatchObject({
      ok: true,
      value: { commandId: "modal.open", inputRoute: "keyboard" },
    });
    expect(
      registry.dispatch(
        { kind: "pointer", gesture: "activate", button: "primary", targetId: null },
        { ...context, inputRoute: "pointer" },
      ),
    ).toMatchObject({ ok: true, value: { commandId: "modal.open", inputRoute: "pointer" } });
    expect(registry.diagnostics()).toEqual([
      {
        input: "keyboard",
        signature: "enter",
        winner: "modal.open",
        loser: "app.open",
        winnerSource: "modal-scope",
        loserSource: "application",
      },
      {
        input: "pointer",
        signature: "activate:primary",
        winner: "modal.open",
        loser: "app.open",
        winnerSource: "modal-scope",
        loserSource: "application",
      },
    ]);

    const conflict = registry.register({
      id: "other.open",
      title: "other",
      source: "application",
      keyboardRoutes: [{ sequence: [stroke("Enter")] }],
    });
    expect(conflict).toMatchObject({ ok: false, error: { code: "interaction-command-conflict" } });
  });

  it("validates programmatic arguments and supports bounded composite contracts", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "editor.goto",
        title: "go to line",
        source: "focused-component",
        argumentSchema: {
          fields: [{ name: "line", kind: "number", required: true }],
        },
      }).ok,
    ).toBe(true);
    const invocation = registry.dispatch(
      { kind: "programmatic", commandId: "editor.goto", arguments: { line: 12 } },
      { ...context, inputRoute: "programmatic" },
    );
    expect(invocation).toMatchObject({
      ok: true,
      value: { commandId: "editor.goto", arguments: { line: 12 } },
    });
    const invalid = registry.dispatch(
      { kind: "programmatic", commandId: "editor.goto", arguments: { line: "12" } },
      { ...context, inputRoute: "programmatic" },
    );
    expect(invalid).toMatchObject({ ok: false, error: { code: "interaction-command-invalid" } });

    const composites = new CompositeKeyRouter();
    expect(
      composites.register({
        id: "leader",
        commandId: "palette.open",
        sequence: [stroke("Control+K"), stroke("P")],
      }),
    ).toEqual({
      ok: true,
      value: true,
    });
    expect(composites.resolve([stroke("Control+K")])).toEqual({
      status: "prefix",
      contractId: "leader",
    });
    expect(composites.resolve([stroke("Control+K"), stroke("P")])).toEqual({
      status: "match",
      contractId: "leader",
      commandId: "palette.open",
    });
  });

  it("advances bounded composite prefixes and retries a mismatched stroke", () => {
    const composites = new CompositeKeyRouter();
    expect(
      composites.register({
        id: "leader.palette",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("k", ["control"]))).toEqual({
      resolution: { status: "prefix", contractId: "leader.palette" },
      sequence: [{ key: "k", modifiers: ["control"] }],
    });
    expect(composites.pending).toEqual([{ key: "k", modifiers: ["control"] }]);
    expect(composites.advance(stroke("x"))).toEqual({
      resolution: { status: "none" },
      sequence: [{ key: "x", modifiers: [] }],
    });
    expect(composites.pending).toEqual([]);
    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    expect(composites.advance(stroke("p"))).toEqual({
      resolution: { status: "match", contractId: "leader.palette", commandId: "palette.open" },
      sequence: [
        { key: "k", modifiers: ["control"] },
        { key: "p", modifiers: [] },
      ],
    });
    expect(composites.pending).toEqual([]);
  });

  it("expires an incomplete sequence using an injected monotonic clock", () => {
    let now = 10;
    const composites = new CompositeKeyRouter({ timeoutMs: 25, now: () => now });
    expect(
      composites.register({
        id: "leader.palette",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    expect(composites.diagnostics()).toMatchObject({
      pending: [{ key: "k", modifiers: ["control"] }],
      pendingSince: 10,
      pendingDeadline: 35,
      timeoutMs: 25,
    });
    now = 35;
    expect(composites.pending).toEqual([]);
    expect(composites.advance(stroke("p"))).toEqual({
      resolution: { status: "none" },
      sequence: [{ key: "p", modifiers: [] }],
    });
  });

  it("does not extend a pending leader when the injected clock rolls back", () => {
    let now = 100;
    const composites = new CompositeKeyRouter({ timeoutMs: 25, now: () => now });
    expect(
      composites.register({
        id: "leader.deep",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p"), stroke("d")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    now = 0;
    expect(composites.advance(stroke("p"))).toMatchObject({
      resolution: { status: "prefix" },
    });
    expect(composites.diagnostics()).toMatchObject({
      pending: [
        { key: "k", modifiers: ["control"] },
        { key: "p", modifiers: [] },
      ],
      pendingSince: 100,
      pendingDeadline: 125,
    });
    now = 124;
    expect(composites.pending).toHaveLength(2);
    now = 125;
    expect(composites.pending).toEqual([]);
  });

  it("clears a pending sequence on Escape without swallowing the key", () => {
    const composites = new CompositeKeyRouter({ now: () => 0 });
    expect(
      composites.register({
        id: "leader.palette",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });
    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    expect(composites.advance(stroke("Escape"))).toEqual({
      resolution: { status: "none" },
      sequence: [{ key: "escape", modifiers: [] }],
    });
    expect(composites.pending).toEqual([]);
  });

  it("rejects prefix-overlapping composite contracts and exposes a stable keyboard legend", () => {
    const composites = new CompositeKeyRouter();
    expect(
      composites.register({
        id: "leader",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }).ok,
    ).toBe(true);
    expect(
      composites.register({
        id: "leader.short",
        commandId: "palette.toggle",
        sequence: [stroke("k", ["control"])],
      }),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-conflict" } });

    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "z.last",
        title: "last",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("z")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "a.first",
        title: "first",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(registry.legend()).toEqual([
      { commandId: "a.first", label: "first", keys: ["a"], disabled: false },
      { commandId: "z.last", label: "last", keys: ["z"], disabled: false },
    ]);
  });

  it("exposes one immutable composite inspection snapshot for leader UIs", () => {
    let now = 10;
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => now });
    expect(
      composites.replace([
        {
          id: "z.palette",
          commandId: "palette.open",
          sequence: [stroke("k", ["control"]), stroke("p")],
        },
        {
          id: "a.help",
          commandId: "help.open",
          sequence: [stroke("?")],
        },
      ]),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    const inspection = composites.inspect();
    expect(inspection).toMatchObject({
      contractCount: 2,
      pending: [{ key: "k", modifiers: ["control"] }],
      pendingDisplay: "Ctrl+K",
      pendingSince: 10,
      pendingDeadline: 1_010,
      contracts: [
        { id: "a.help", signature: "?", display: "?" },
        { id: "z.palette", signature: "control+k>p", display: "Ctrl+K P" },
      ],
      conflicts: [],
    });
    expect(Object.isFrozen(inspection)).toBe(true);
    expect(Object.isFrozen(inspection.contracts)).toBe(true);
    expect(Object.isFrozen(inspection.contracts[1]?.sequence)).toBe(true);
    now = 1_010;
    expect(composites.inspect().pending).toEqual([]);
  });

  it("exposes the same deterministic leader inspection through the keyboard router", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(
      registry.register({
        id: "palette.open",
        title: "open palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }),
    ).toMatchObject({ ok: true });
    const composites = new CompositeKeyRouter({ now: () => 10 });
    const router = new KeyboardRouter(registry, dispatcher, composites);

    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("k", ["control"])] },
        { ...context, focusedNodeId: null },
      ),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });

    expect(router.compositeInspection).toMatchObject({
      contractCount: 1,
      pending: [{ key: "k", modifiers: ["control"] }],
      contracts: [
        {
          id: "palette.open:sequence:0",
          signature: "control+k>p",
          display: "Ctrl+K P",
        },
      ],
      pendingDisplay: "Ctrl+K",
    });
    expect(Object.isFrozen(router.compositeInspection)).toBe(true);
  });

  it("resolves an eligible exact route before a longer prefix", () => {
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    expect(
      composites.register({
        id: "leader.exact",
        commandId: "leader.toggle",
        sequence: [stroke("k", ["control"])],
      }),
    ).toMatchObject({ ok: true });
    expect(
      composites.register({
        id: "leader.prefix",
        commandId: "leader.palette",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("k", ["control"]))).toEqual({
      resolution: {
        status: "match",
        contractId: "leader.exact",
        commandId: "leader.toggle",
      },
      sequence: [{ key: "k", modifiers: ["control"] }],
    });
    expect(composites.pending).toEqual([]);
    expect(composites.resolve([stroke("k", ["control"])], new Set(["leader.palette"]))).toEqual({
      status: "prefix",
      contractId: "leader.prefix",
    });
  });

  it("keeps overlapping route resolution deterministic regardless of registration order", () => {
    const composites = new CompositeKeyRouter({ allowOverlapping: true });
    expect(
      composites.register({
        id: "z.exact",
        commandId: "z.command",
        sequence: [stroke("k", ["control"])],
      }),
    ).toMatchObject({ ok: true });
    expect(
      composites.register({
        id: "a.exact",
        commandId: "a.command",
        sequence: [stroke("k", ["control"])],
      }),
    ).toMatchObject({ ok: true });
    expect(
      composites.register({
        id: "z.prefix",
        commandId: "z.long",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });
    expect(
      composites.register({
        id: "a.prefix",
        commandId: "a.long",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.resolve([stroke("k", ["control"])])).toEqual({
      status: "match",
      contractId: "a.exact",
      commandId: "a.command",
    });
    expect(composites.resolve([stroke("k", ["control"]), stroke("p")])).toEqual({
      status: "match",
      contractId: "a.prefix",
      commandId: "a.long",
    });
  });

  it("does not mistake a textual key prefix for a composite sequence prefix", () => {
    const composites = new CompositeKeyRouter({ allowOverlapping: true });
    expect(
      composites.register({
        id: "leader.word",
        commandId: "leader.word",
        sequence: [stroke("kebab")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.resolve([stroke("k")])).toEqual({ status: "none" });
    expect(composites.advance(stroke("k"))).toEqual({
      resolution: { status: "none" },
      sequence: [{ key: "k", modifiers: [] }],
    });
    expect(composites.pending).toEqual([]);
    expect(composites.resolve([stroke("kebab")])).toEqual({
      status: "match",
      contractId: "leader.word",
      commandId: "leader.word",
    });
  });

  it("keeps the timeout bounded and preserves modified Escape routes", () => {
    let now = 100;
    const composites = new CompositeKeyRouter({
      timeoutMs: Number.MAX_SAFE_INTEGER,
      now: () => now,
    });
    expect(composites.diagnostics().timeoutMs).toBe(MAX_COMPOSITE_TIMEOUT_MS);
    expect(
      composites.register({
        id: "leader.modified-escape",
        commandId: "leader.modified-escape",
        sequence: [stroke("Escape", ["control"]), stroke("p")],
      }),
    ).toMatchObject({ ok: true });

    expect(composites.advance(stroke("Escape", ["control"]))).toMatchObject({
      resolution: { status: "prefix" },
    });
    expect(composites.pending).toEqual([{ key: "escape", modifiers: ["control"] }]);
    now = 100 + MAX_COMPOSITE_TIMEOUT_MS;
    expect(composites.pending).toEqual([]);

    const invalidTimeout = new CompositeKeyRouter({ timeoutMs: Number.NaN, now: () => 0 });
    expect(invalidTimeout.diagnostics().timeoutMs).toBe(DEFAULT_COMPOSITE_TIMEOUT_MS);
  });

  it("exposes layered keymaps and generated multi-stroke legend metadata", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "editor.palette",
        title: "open editor palette",
        source: "focused-component",
        layer: "editor",
        focusScopeId: "editor",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "app.help",
        title: "show help",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("?")] }],
      }).ok,
    ).toBe(true);

    expect(registry.layers().map((layer) => layer.id)).toEqual(["editor", "application"]);
    expect(registry.legendMetadata({ ...context, focusScopeId: "editor" })).toMatchObject([
      {
        commandId: "app.help",
        active: true,
        routes: [{ signature: "?", display: "?", multiStroke: false }],
      },
      {
        commandId: "editor.palette",
        active: true,
        layer: "editor",
        routes: [
          {
            signature: "control+k>p",
            display: "Ctrl+K P",
            multiStroke: true,
            sequence: [
              { key: "k", modifiers: ["control"] },
              { key: "p", modifiers: [] },
            ],
          },
        ],
      },
    ]);
    expect(registry.inspect({ ...context, focusScopeId: "other" }).layers).toMatchObject([
      { id: "editor", active: false },
      { id: "application", active: true },
    ]);
    const inspection = registry.inspect({ ...context, focusScopeId: "editor" });
    expect(inspection.truncated).toBe(false);
    expect(inspection.layers[0]).not.toHaveProperty("commands");
    expect(Object.isFrozen(inspection)).toBe(true);
    expect(Object.isFrozen(inspection.legend)).toBe(true);
    expect(Object.isFrozen(inspection.legend[1]?.routes)).toBe(true);
    expect(Object.isFrozen(inspection.legend[1]?.routes[0]?.sequence)).toBe(true);
  });

  it("marks predicate-gated keymap entries inactive and contains predicate failures", () => {
    let predicateCalls = 0;
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "editor.only",
        title: "editor action",
        source: "focused-component",
        focusScopeId: "editor",
        contextPredicate: () => {
          predicateCalls += 1;
          return false;
        },
        keyboardRoutes: [{ keys: [stroke("e")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "other.throwing",
        title: "other action",
        source: "application",
        contextPredicate: () => {
          throw new Error("unrelated");
        },
        keyboardRoutes: [{ keys: [stroke("o")] }],
      }).ok,
    ).toBe(true);

    const inspection = registry.inspect({ ...context, focusScopeId: "editor" });
    expect(inspection.legend).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "editor.only", active: false }),
        expect.objectContaining({ commandId: "other.throwing", active: false }),
      ]),
    );
    expect(inspection.layers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "focused-component", active: false }),
        expect.objectContaining({ id: "application", active: false }),
      ]),
    );
    expect(predicateCalls).toBe(1);
  });

  it("diagnoses leader prefix overlaps while preserving exact-match precedence", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "leader.toggle",
        title: "toggle palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"])] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "leader.open",
        title: "open palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(registry.diagnostics()).toMatchObject([
      {
        kind: "prefix",
        signature: "control+k",
        conflictingSignature: "control+k>p",
      },
    ]);

    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    expect(
      composites.replace([
        {
          id: "leader.toggle",
          commandId: "leader.toggle",
          sequence: [stroke("k", ["control"])],
        },
        {
          id: "leader.open",
          commandId: "leader.open",
          sequence: [stroke("k", ["control"]), stroke("p")],
        },
      ]),
    ).toMatchObject({ ok: true });
    expect(composites.diagnostics().conflicts).toMatchObject([
      {
        kind: "prefix",
        signature: "control+k",
        conflictingSignature: "control+k>p",
        contractId: "leader.toggle",
        conflictingContractId: "leader.open",
      },
    ]);
    expect(composites.advance(stroke("k", ["control"]))).toMatchObject({
      resolution: { status: "match", contractId: "leader.toggle" },
    });
  });

  it("reports exact and prefix composite conflicts in deterministic order", () => {
    const composites = new CompositeKeyRouter({ allowOverlapping: true });
    expect(
      composites.replace([
        {
          id: "z.exact",
          commandId: "z.command",
          sequence: [stroke("k")],
        },
        {
          id: "a.exact",
          commandId: "a.command",
          sequence: [stroke("k")],
        },
        {
          id: "leader",
          commandId: "leader.command",
          sequence: [stroke("k"), stroke("p")],
        },
      ]),
    ).toMatchObject({ ok: true });

    expect(composites.diagnostics().conflicts).toEqual([
      {
        kind: "exact",
        signature: "k",
        conflictingSignature: "k",
        contractId: "a.exact",
        conflictingContractId: "z.exact",
        commandId: "a.command",
        conflictingCommandId: "z.command",
      },
      {
        kind: "prefix",
        signature: "k",
        conflictingSignature: "k>p",
        contractId: "a.exact",
        conflictingContractId: "leader",
        commandId: "a.command",
        conflictingCommandId: "leader.command",
      },
      {
        kind: "prefix",
        signature: "k",
        conflictingSignature: "k>p",
        contractId: "z.exact",
        conflictingContractId: "leader",
        commandId: "z.command",
        conflictingCommandId: "leader.command",
      },
    ]);
  });

  it("bounds untrusted keymap inspection output and marks truncation", () => {
    const commands: StoredCommand[] = [];
    for (let index = 0; index < MAX_INTERACTION_COMMANDS + 1; index += 1) {
      commands.push({
        definition: {
          id: `command.${index}`,
          title: `command ${index}`,
          source: "application",
        },
        keyboard: ["a"],
        keyboardSequences: [[stroke("a")]],
        pointer: [],
      });
    }

    const inspection = inspectKeymap(1, commands, []);
    expect(inspection.truncated).toBe(true);
    expect(inspection.legend.length).toBeLessThanOrEqual(MAX_INTERACTION_COMMANDS);
    expect(inspection.layers).toHaveLength(1);
    expect(inspection.layers[0]?.commandIds.length).toBeLessThanOrEqual(MAX_INTERACTION_COMMANDS);
    expect(inspection.layers[0]?.bindings.length).toBeLessThanOrEqual(MAX_INTERACTION_COMMANDS);
  });

  it("clears a pending leader when its focused semantic scope changes", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "editor.palette",
        title: "open editor palette",
        source: "focused-component",
        focusScopeId: "editor",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("k", ["control"])] },
        { ...context, focusScopeId: "editor" },
      ),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(composites.pending).toHaveLength(1);
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("p")] },
        { ...context, focusScopeId: "other" },
      ),
    ).toEqual({
      ok: true,
      value: { targetId: 2n, command: null, event: null, handled: false },
    });
    expect(composites.pending).toEqual([]);
  });

  it("integrates a pending composite sequence with keyboard dispatch", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "palette.open",
        title: "open palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter();
    expect(
      composites.register({
        id: "leader.palette",
        commandId: "palette.open",
        sequence: [stroke("k", ["control"]), stroke("p")],
      }).ok,
    ).toBe(true);
    const received: string[] = [];
    expect(dispatcher.addListener(2n, "target", (event) => received.push(event.kind)).ok).toBe(
      true,
    );
    const router = new KeyboardRouter(registry, dispatcher, composites);

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k", ["control"])] }, context),
    ).toEqual({
      ok: true,
      value: { targetId: 2n, command: null, event: null, handled: true },
    });
    expect(router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, context)).toMatchObject({
      ok: true,
      value: {
        targetId: 2n,
        handled: true,
        command: {
          commandId: "palette.open",
          sequence: [
            { key: "k", modifiers: ["control"] },
            { key: "p", modifiers: [] },
          ],
        },
      },
    });
    expect(received).toEqual(["keyboard"]);
    expect(composites.pending).toEqual([]);
  });

  it("keeps exact routes and focus-scope precedence deterministic with overlaps", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(10n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "app.palette",
        title: "open palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.palette",
        title: "open focused palette",
        source: "focused-component",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "modal.palette",
        title: "open modal palette",
        source: "modal-scope",
        targetId: 10n,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);

    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("k", ["control"])] },
        { ...context, focusedNodeId: 2n },
      ),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(router.compositeDiagnostics).toMatchObject({
      pending: [{ key: "k", modifiers: ["control"] }],
      contractCount: 3,
    });
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("p")] },
        { ...context, focusedNodeId: 2n },
      ),
    ).toMatchObject({ ok: true, value: { command: { commandId: "focused.palette" } } });

    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("k", ["control"])] },
        { ...context, focusedNodeId: 10n, modalScopeId: "dialog" },
      ),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("p")] },
        { ...context, focusedNodeId: 10n, modalScopeId: "dialog" },
      ),
    ).toMatchObject({ ok: true, value: { command: { commandId: "modal.palette" } } });
  });

  it("keeps a valid longer prefix when an exact predicate is false", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    let predicateCalls = 0;
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "context.exact",
        title: "context exact",
        source: "application",
        contextPredicate: () => {
          predicateCalls += 1;
          return false;
        },
        keyboardRoutes: [{ keys: [stroke("k", ["control"])] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "context.prefix",
        title: "context prefix",
        source: "application",
        contextPredicate: () => {
          predicateCalls += 1;
          return true;
        },
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k", ["control"])] }, context),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(predicateCalls).toBe(2);
    expect(composites.pending).toEqual([{ key: "k", modifiers: ["control"] }]);
    expect(router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, context)).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "context.prefix" } },
    });
    expect(predicateCalls).toBe(3);
  });

  it("keeps a valid longer prefix when the false exact predicate is registered later", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "context.prefix",
        title: "context prefix",
        source: "application",
        contextPredicate: () => true,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "context.exact",
        title: "context exact",
        source: "application",
        contextPredicate: () => false,
        keyboardRoutes: [{ keys: [stroke("k", ["control"])] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k", ["control"])] }, context),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(composites.pending).toEqual([{ key: "k", modifiers: ["control"] }]);
    expect(router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, context)).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "context.prefix" } },
    });
  });

  it("does not evaluate standalone retry predicates while a pending route resolves", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    let unrelatedCalls = 0;
    expect(
      registry.register({
        id: "palette.open",
        title: "open palette",
        source: "application",
        contextPredicate: () => true,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "standalone.p",
        title: "standalone p",
        source: "application",
        contextPredicate: () => {
          unrelatedCalls += 1;
          throw new Error("standalone retry must not run");
        },
        keyboardRoutes: [{ keys: [stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);
    const keyboardContext = { ...context, focusedNodeId: null };

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k", ["control"])] }, keyboardContext),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(composites.pending).toEqual([{ key: "k", modifiers: ["control"] }]);

    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, keyboardContext),
    ).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "palette.open" } },
    });
    expect(unrelatedCalls).toBe(0);
  });

  it("does not let an unrelated throwing predicate poison keyboard input", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "unrelated.throwing",
        title: "unrelated throwing route",
        source: "application",
        contextPredicate: () => {
          throw new Error("not this key");
        },
        keyboardRoutes: [{ keys: [stroke("x")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "ordinary.action",
        title: "ordinary action",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    const result = new KeyboardRouter(registry, new EventDispatcher()).dispatch(
      { kind: "keyboard", sequence: [stroke("a")] },
      { ...context, focusedNodeId: null },
    );
    expect(result).toMatchObject({
      ok: true,
      value: { command: { commandId: "ordinary.action" }, handled: true },
    });
  });

  it("does not evaluate a lower-precedence throwing predicate after a match", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    let lowerCalls = 0;
    let higherCalls = 0;
    expect(
      registry.register({
        id: "application.throwing",
        title: "application fallback",
        source: "application",
        contextPredicate: () => {
          lowerCalls += 1;
          throw new Error("the higher-precedence route must win");
        },
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.action",
        title: "focused action",
        source: "focused-component",
        contextPredicate: () => {
          higherCalls += 1;
          return true;
        },
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    const keyboardContext = { ...context, focusedNodeId: null };

    expect(
      new KeyboardRouter(registry, dispatcher).dispatch(
        { kind: "keyboard", sequence: [stroke("a")] },
        keyboardContext,
      ),
    ).toMatchObject({
      ok: true,
      value: { command: { commandId: "focused.action" }, handled: true },
    });
    expect(higherCalls).toBe(1);
    expect(lowerCalls).toBe(0);

    expect(
      registry.dispatch({ kind: "keyboard", sequence: [stroke("a")] }, keyboardContext),
    ).toMatchObject({ ok: true, value: { commandId: "focused.action" } });
    expect(higherCalls).toBe(2);
    expect(lowerCalls).toBe(0);
  });

  it("short-circuits a lower predicate after a predicate-free exact winner", () => {
    const registry = new CommandRegistry();
    let lowerCalls = 0;
    expect(
      registry.register({
        id: "application.throwing",
        title: "application fallback",
        source: "application",
        contextPredicate: () => {
          lowerCalls += 1;
          throw new Error("the predicate-free route must win");
        },
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.action",
        title: "focused action",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);

    const result = new KeyboardRouter(registry, new EventDispatcher()).dispatch(
      { kind: "keyboard", sequence: [stroke("a")] },
      { ...context, focusedNodeId: null },
    );
    expect(result).toMatchObject({
      ok: true,
      value: { command: { commandId: "focused.action" }, handled: true },
    });
    expect(lowerCalls).toBe(0);
  });

  it("short-circuits a lower predicate while resolving a predicate-free prefix winner", () => {
    const registry = new CommandRegistry();
    let lowerCalls = 0;
    expect(
      registry.register({
        id: "application.throwing",
        title: "application fallback",
        source: "application",
        contextPredicate: () => {
          lowerCalls += 1;
          throw new Error("the predicate-free prefix must win");
        },
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.palette",
        title: "focused palette",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p")] }],
      }).ok,
    ).toBe(true);

    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, new EventDispatcher(), composites);
    const keyboardContext = { ...context, focusedNodeId: null };
    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k")] }, keyboardContext),
    ).toMatchObject({ ok: true, value: { command: null, handled: true } });
    expect(lowerCalls).toBe(0);
    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, keyboardContext),
    ).toMatchObject({
      ok: true,
      value: { command: { commandId: "focused.palette" }, handled: true },
    });
    expect(lowerCalls).toBe(0);
  });

  it("filters static keyboard scope and target mismatches before winner predicates", () => {
    const registry = new CommandRegistry();
    let filteredCalls = 0;
    expect(
      registry.register({
        id: "application.other-scope",
        title: "other scope fallback",
        source: "application",
        focusScopeId: "other",
        contextPredicate: () => {
          filteredCalls += 1;
          throw new Error("an inactive scope must not be evaluated");
        },
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "application.other-target",
        title: "other target fallback",
        source: "library",
        targetId: 99n,
        contextPredicate: () => {
          filteredCalls += 1;
          throw new Error("an inactive target must not be evaluated");
        },
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.action",
        title: "focused action",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);

    const result = new KeyboardRouter(registry, new EventDispatcher()).dispatch(
      { kind: "keyboard", sequence: [stroke("a")] },
      { ...context, focusedNodeId: null, focusScopeId: "active" },
    );
    expect(result).toMatchObject({
      ok: true,
      value: { command: { commandId: "focused.action" }, handled: true },
    });
    expect(filteredCalls).toBe(0);
  });

  it("does not evaluate unrelated throwing routes after a predicate-free prefix winner", () => {
    const registry = new CommandRegistry();
    let unrelatedCalls = 0;
    expect(
      registry.register({
        id: "application.other-key",
        title: "other key fallback",
        source: "application",
        contextPredicate: () => {
          unrelatedCalls += 1;
          throw new Error("an unrelated key must not be evaluated");
        },
        keyboardRoutes: [{ keys: [stroke("x")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "focused.palette",
        title: "focused palette",
        source: "focused-component",
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p")] }],
      }).ok,
    ).toBe(true);

    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, new EventDispatcher(), composites);
    const keyboardContext = { ...context, focusedNodeId: null };
    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k")] }, keyboardContext),
    ).toMatchObject({ ok: true, value: { command: null, handled: true } });
    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, keyboardContext),
    ).toMatchObject({
      ok: true,
      value: { command: { commandId: "focused.palette" }, handled: true },
    });
    expect(unrelatedCalls).toBe(0);
  });

  it("prefers an exact route without evaluating a throwing longer prefix", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    let prefixCalls = 0;
    expect(
      registry.register({
        id: "ordinary.action",
        title: "ordinary action",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("a")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "unrelated.prefix",
        title: "unrelated prefix",
        source: "application",
        contextPredicate: () => {
          prefixCalls += 1;
          throw new Error("the exact route must win");
        },
        keyboardRoutes: [{ keys: [stroke("a"), stroke("x")] }],
      }).ok,
    ).toBe(true);
    const router = new KeyboardRouter(
      registry,
      dispatcher,
      new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 }),
    );

    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("a")] },
        { ...context, focusedNodeId: null },
      ),
    ).toMatchObject({
      ok: true,
      value: { command: { commandId: "ordinary.action" }, handled: true },
    });
    expect(prefixCalls).toBe(0);
  });

  it("evaluates eligibility predicates only for matching exact or prefix routes", () => {
    const registry = new CommandRegistry();
    let unrelatedCalls = 0;
    let matchingCalls = 0;
    expect(
      registry.register({
        id: "unrelated.throwing",
        title: "unrelated throwing route",
        source: "application",
        contextPredicate: () => {
          unrelatedCalls += 1;
          throw new Error("not this route");
        },
        keyboardRoutes: [{ keys: [stroke("x")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "matching.prefix",
        title: "matching prefix route",
        source: "application",
        contextPredicate: () => {
          matchingCalls += 1;
          return true;
        },
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p")] }],
      }).ok,
    ).toBe(true);

    expect(
      registry.resolveEligibleKeyboardCommandIds(context, [[stroke("a")]], true),
    ).toMatchObject({ ok: true, value: [] });
    expect(unrelatedCalls).toBe(0);
    expect(matchingCalls).toBe(0);
    expect(
      registry.resolveEligibleKeyboardCommandIds(context, [[stroke("k")]], true),
    ).toMatchObject({ ok: true, value: ["matching.prefix"] });
    expect(unrelatedCalls).toBe(0);
    expect(matchingCalls).toBe(1);
    expect(
      registry.resolveEligibleKeyboardCommandIds(context, [[stroke("k"), stroke("p")]]),
    ).toMatchObject({ ok: true, value: ["matching.prefix"] });
    expect(unrelatedCalls).toBe(0);
    expect(matchingCalls).toBe(2);
  });

  it("does not evaluate longer prefixes for an atomic multi-stroke input", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "ordinary.sequence",
        title: "ordinary sequence",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "unrelated.longer",
        title: "unrelated longer sequence",
        source: "application",
        contextPredicate: () => {
          throw new Error("not this atomic route");
        },
        keyboardRoutes: [{ keys: [stroke("k"), stroke("p"), stroke("q")] }],
      }).ok,
    ).toBe(true);

    const result = new KeyboardRouter(
      registry,
      new EventDispatcher(),
      new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 }),
    ).dispatch(
      { kind: "keyboard", sequence: [stroke("k"), stroke("p")] },
      { ...context, focusedNodeId: null },
    );
    expect(result).toMatchObject({
      ok: true,
      value: { command: { commandId: "ordinary.sequence" }, handled: true },
    });
  });

  it("clears a pending sequence when its focused target becomes unavailable", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    expect(
      registry.register({
        id: "palette.open",
        title: "open palette",
        source: "focused-component",
        targetId: 2n,
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);
    expect(
      router.dispatch({ kind: "keyboard", sequence: [stroke("k", ["control"])] }, context),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(composites.pending).toHaveLength(1);

    expect(dispatcher.replaceTargets([pointerTarget(2n, null, true)])).toMatchObject({
      ok: true,
    });
    expect(router.dispatch({ kind: "keyboard", sequence: [stroke("p")] }, context)).toEqual({
      ok: true,
      value: { targetId: 2n, command: null, event: null, handled: false },
    });
    expect(composites.pending).toEqual([]);
  });

  it("does not append an atomic multi-stroke input to a pending prefix", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    expect(
      registry.register({
        id: "palette.open",
        title: "open palette",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("k", ["control"]), stroke("p")] }],
      }).ok,
    ).toBe(true);
    const composites = new CompositeKeyRouter({ allowOverlapping: true, now: () => 0 });
    const router = new KeyboardRouter(registry, dispatcher, composites);
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("k", ["control"])] },
        { ...context, focusedNodeId: null },
      ),
    ).toMatchObject({ ok: true, value: { handled: true, command: null } });
    expect(
      router.dispatch(
        { kind: "keyboard", sequence: [stroke("p"), stroke("p")] },
        { ...context, focusedNodeId: null },
      ),
    ).toMatchObject({ ok: true, value: { handled: false, command: null } });
    expect(composites.pending).toEqual([]);
  });

  it("propagates synthetic events through capture, target, and bubble phases", () => {
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(2n, 1n)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(3n, 2n)).ok).toBe(true);
    const trace: string[] = [];
    dispatcher.addListener(1n, "capture", (event) =>
      trace.push(`capture:${event.currentTargetId}`),
    );
    dispatcher.addListener(2n, "capture", (event) =>
      trace.push(`capture:${event.currentTargetId}`),
    );
    dispatcher.addListener(3n, "target", (event) => {
      trace.push(`target:${event.currentTargetId}`);
      event.preventDefault();
    });
    dispatcher.addListener(2n, "bubble", (event) => {
      trace.push(`bubble:${event.currentTargetId}`);
      event.stopPropagation();
    });
    dispatcher.addListener(1n, "bubble", (event) => trace.push(`bubble:${event.currentTargetId}`));

    const input: InteractionInput = { kind: "programmatic", commandId: "test" };
    const result = dispatcher.dispatch(3n, input);
    expect(result).toMatchObject({ ok: true, value: { path: [3n, 2n, 1n] } });
    expect(trace).toEqual(["capture:1", "capture:2", "target:3", "bubble:2"]);
    expect(result).toMatchObject({
      ok: true,
      value: { event: { defaultPrevented: true, propagationStopped: true } },
    });
  });

  it("keeps focus separate from selection, traps modals, and consumes one Escape action", () => {
    const focus = new FocusManager();
    expect(focus.registerScope({ id: "main", nodeIds: [1n, 2n, 3n] }).ok).toBe(true);
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(focus.select(3n, true)).toEqual({ ok: true, value: [3n] });
    expect(focus.move("next")).toEqual({ ok: true, value: 3n });
    expect(focus.state.selectedNodeIds).toEqual([3n]);

    expect(
      focus.registerScope({
        id: "dialog",
        nodeIds: [10n, 11n],
        modal: true,
        parentId: "main",
        invokerId: 2n,
      }).ok,
    ).toBe(true);
    expect(focus.pushModal("dialog")).toEqual({ ok: true, value: 2n });
    expect(focus.focus(1n)).toMatchObject({
      ok: false,
      error: { code: "interaction-focus-invalid" },
    });
    expect(focus.focus(11n)).toEqual({ ok: true, value: 11n });
    expect(focus.handleEscape()).toMatchObject({
      ok: true,
      value: { handled: true, action: { kind: "modal" } },
    });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(focus.state.modalScopeIds).toEqual([]);

    const dismiss = focus.registerEscape({ id: "editor", kind: "editing" });
    expect(dismiss.ok).toBe(true);
    expect(focus.handleEscape()).toMatchObject({ ok: true, value: { action: { id: "editor" } } });
    expect(focus.handleEscape()).toEqual({ ok: true, value: { handled: false, action: null } });
  });

  it("does not route global background commands through an active modal", () => {
    const registry = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    expect(dispatcher.registerTarget(pointerTarget(10n, null)).ok).toBe(true);
    expect(focus.registerScope({ id: "main", nodeIds: [1n] }).ok).toBe(true);
    expect(
      focus.registerScope({ id: "dialog", nodeIds: [10n], modal: true, parentId: "main" }).ok,
    ).toBe(true);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(focus.pushModal("dialog")).toEqual({ ok: true, value: 1n });
    expect(focus.focus(10n)).toEqual({ ok: true, value: 10n });
    expect(
      registry.register({
        id: "background.help",
        title: "background help",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("?")] }],
      }).ok,
    ).toBe(true);

    const result = new KeyboardRouter(registry, dispatcher).dispatch(
      { kind: "keyboard", sequence: [stroke("?")] },
      {
        focusedNodeId: focus.state.focusedNodeId,
        modalScopeId: "dialog",
        selectedNodeIds: focus.state.selectedNodeIds,
        inputRoute: "keyboard",
      },
    );
    expect(result).toEqual({
      ok: true,
      value: { targetId: 10n, command: null, event: null, handled: false },
    });
  });

  it("keeps targeted pointer commands available inside an active modal", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "modal.button",
        title: "modal button",
        source: "focused-component",
        targetId: 11n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);
    expect(
      registry.register({
        id: "background.help",
        title: "background help",
        source: "application",
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }).ok,
    ).toBe(true);

    const modalContext: CommandContext = {
      focusedNodeId: 10n,
      modalScopeId: "dialog",
      selectedNodeIds: [],
      inputRoute: "pointer",
    };
    expect(
      registry.dispatch(
        { kind: "pointer", gesture: "activate", button: "primary", targetId: 11n },
        modalContext,
      ),
    ).toMatchObject({ ok: true, value: { commandId: "modal.button", inputRoute: "pointer" } });
    expect(
      registry.dispatch(
        { kind: "pointer", gesture: "activate", button: "primary", targetId: null },
        modalContext,
      ),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-missing" } });
  });

  it("restores nested modal focus without escaping the remaining modal scope", () => {
    const focus = new FocusManager();
    expect(focus.registerScope({ id: "main", nodeIds: [1n] }).ok).toBe(true);
    expect(
      focus.registerScope({ id: "dialog", nodeIds: [10n], modal: true, parentId: "main" }).ok,
    ).toBe(true);
    expect(
      focus.registerScope({ id: "confirm", nodeIds: [20n], modal: true, parentId: "dialog" }).ok,
    ).toBe(true);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(focus.pushModal("dialog")).toEqual({ ok: true, value: 1n });
    expect(focus.focus(10n)).toEqual({ ok: true, value: 10n });
    expect(focus.pushModal("confirm")).toEqual({ ok: true, value: 10n });
    expect(focus.focus(20n)).toEqual({ ok: true, value: 20n });

    expect(focus.popModal()).toEqual({ ok: true, value: 10n });
    expect(focus.state).toMatchObject({
      activeScopeId: "dialog",
      focusedNodeId: 10n,
      modalScopeIds: ["dialog"],
    });
    expect(focus.focus(1n)).toMatchObject({
      ok: false,
      error: { code: "interaction-focus-invalid" },
    });
    expect(focus.popModal()).toEqual({ ok: true, value: 1n });
    expect(focus.state).toMatchObject({
      activeScopeId: "main",
      focusedNodeId: 1n,
      modalScopeIds: [],
    });
  });

  it("restores an explicit modal invoker after keyboard dismissal", () => {
    const focus = new FocusManager();
    expect(focus.registerScope({ id: "main", nodeIds: [1n, 2n] }).ok).toBe(true);
    expect(
      focus.registerScope({ id: "dialog", nodeIds: [10n], modal: true, parentId: "main" }).ok,
    ).toBe(true);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(focus.pushModal("dialog", 2n)).toEqual({ ok: true, value: 2n });

    expect(focus.handleEscape()).toMatchObject({
      ok: true,
      value: { handled: true, action: { id: "modal:dialog" } },
    });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("replaces command bindings off to the side and rolls back invalid candidates", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "old.route",
        title: "old route",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("enter")] }],
      }).ok,
    ).toBe(true);
    expect(
      registry.replace([
        {
          id: "new.route",
          title: "new route",
          source: "application",
          keyboardRoutes: [{ keys: [stroke("tab")] }],
        },
      ]),
    ).toEqual({ ok: true, value: true });
    expect(registry.get("old.route")).toBeUndefined();
    expect(registry.get("new.route")).toMatchObject({ id: "new.route" });
    expect(
      registry.dispatch({ kind: "keyboard", sequence: [stroke("tab")] }, context),
    ).toMatchObject({ ok: true, value: { commandId: "new.route" } });

    const before = registry.list();
    expect(
      registry.replace([
        {
          id: "new.route",
          title: "new route",
          source: "application",
          keyboardRoutes: [{ keys: [stroke("left")] }],
        },
        {
          id: "new.route",
          title: "duplicate route",
          source: "application",
          keyboardRoutes: [{ keys: [stroke("right")] }],
        },
      ]),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-invalid" } });
    expect(registry.list()).toEqual(before);
    expect(
      registry.dispatch({ kind: "keyboard", sequence: [stroke("tab")] }, context),
    ).toMatchObject({ ok: true, value: { commandId: "new.route" } });
  });

  it("replaces target ancestry atomically while retaining listeners for stable IDs", () => {
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(2n, 1n)).ok).toBe(true);
    const received: string[] = [];
    expect(
      dispatcher.addListener(2n, "target", (event) => received.push(event.kind)),
    ).toMatchObject({ ok: true });

    expect(
      dispatcher.replaceTargets([
        pointerTarget(1n, null),
        pointerTarget(2n, 3n),
        pointerTarget(3n, null),
      ]),
    ).toEqual({ ok: true, value: true });
    expect(dispatcher.dispatch(2n, { kind: "programmatic", commandId: "route" })).toMatchObject({
      ok: true,
      value: { path: [2n, 3n] },
    });
    expect(received).toEqual(["programmatic"]);

    expect(dispatcher.replaceTargets([pointerTarget(1n, 2n), pointerTarget(2n, 1n)])).toMatchObject(
      { ok: false, error: { code: "interaction-target-invalid" } },
    );
    expect(dispatcher.dispatch(2n, { kind: "programmatic", commandId: "route" })).toMatchObject({
      ok: true,
      value: { path: [2n, 3n] },
    });
    expect(received).toEqual(["programmatic", "programmatic"]);
  });

  it("reconciles focus scopes while preserving focus and modal invokers", () => {
    const focus = new FocusManager();
    expect(
      focus.replaceScopes([
        { id: "root", nodeIds: [1n, 2n] },
        { id: "dialog", nodeIds: [10n, 11n], modal: true, parentId: "root", invokerId: 2n },
      ]),
    ).toEqual({ ok: true, value: true });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(focus.select(1n, true)).toEqual({ ok: true, value: [1n] });
    expect(focus.pushModal("dialog")).toEqual({ ok: true, value: 2n });
    expect(focus.focus(10n)).toEqual({ ok: true, value: 10n });

    expect(
      focus.replaceScopes([
        { id: "root", nodeIds: [1n, 2n, 3n] },
        { id: "dialog", nodeIds: [10n, 12n], modal: true, parentId: "root", invokerId: 2n },
      ]),
    ).toEqual({ ok: true, value: true });
    expect(focus.state).toMatchObject({
      focusedNodeId: 10n,
      selectedNodeIds: [1n],
      activeScopeId: "dialog",
      modalScopeIds: ["dialog"],
    });

    const beforeState = focus.state;
    expect(
      focus.replaceScopes([
        { id: "root", nodeIds: [1n, 2n, 3n] },
        { id: "dialog", nodeIds: [10n, 12n], modal: true, parentId: "missing" },
      ]),
    ).toMatchObject({ ok: false, error: { code: "interaction-focus-invalid" } });
    expect(focus.state).toEqual(beforeState);

    expect(focus.replaceScopes([{ id: "root", nodeIds: [1n, 2n, 3n] }])).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.state).toMatchObject({
      focusedNodeId: 2n,
      selectedNodeIds: [1n],
      activeScopeId: "root",
      modalScopeIds: [],
    });
  });

  it("hits only visible owner spans in final layer/paint order and activates on matching release", () => {
    const hitTester = new HitTester();
    expect(
      hitTester.replace([
        {
          targetId: 1n,
          ownerId: 1n,
          rect: { column: 0, row: 0, width: 8, height: 2 },
          ownerSpan: { column: 0, row: 0, width: 4, height: 1 },
          layer: "content",
          paintOrder: 1,
          visible: true,
          pointerEvents: "auto",
        },
        {
          targetId: 2n,
          ownerId: 2n,
          rect: { column: 0, row: 0, width: 8, height: 2 },
          clipRect: { column: 2, row: 0, width: 4, height: 2 },
          layer: "modal",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toEqual({ ok: true, value: true });
    expect(hitTester.hitTest(3, 0)).toMatchObject({
      ok: true,
      value: { targetId: 2n, layer: "modal" },
    });
    expect(hitTester.hitTest(6, 0)).toEqual({ ok: true, value: null });

    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(2n, null)).ok).toBe(true);
    const router = new PointerRouter(hitTester, dispatcher);
    const press = router.press({
      kind: "pointer",
      pointerId: 1,
      phase: "press",
      column: 3,
      row: 0,
      gesture: "activate",
      button: "primary",
    });
    expect(press).toMatchObject({ ok: true, value: { targetId: 2n, activated: false } });
    const releaseAway = router.release({
      kind: "pointer",
      pointerId: 1,
      phase: "release",
      column: 0,
      row: 0,
      gesture: "activate",
      button: "primary",
    });
    expect(releaseAway).toMatchObject({ ok: true, value: { activated: false, cancelled: true } });

    expect(dispatcher.addListener(2n, "target", (event) => event.preventDefault()).ok).toBe(true);
    expect(
      router.wheel({
        kind: "wheel",
        pointerId: 2,
        column: 3,
        row: 0,
        deltaColumn: 0,
        deltaRow: 1,
      }),
    ).toMatchObject({
      ok: true,
      value: { targetId: 2n, event: { event: { defaultPrevented: true } } },
    });

    const capturedPress = router.press({
      kind: "pointer",
      pointerId: 3,
      phase: "press",
      column: 3,
      row: 0,
      gesture: "activate",
      button: "primary",
    });
    expect(capturedPress).toMatchObject({ ok: true });
    expect(router.capture(3, 2n)).toEqual({ ok: true, value: true });
    expect(
      router.release({
        kind: "pointer",
        pointerId: 3,
        phase: "release",
        column: 7,
        row: 0,
        gesture: "activate",
        button: "primary",
      }),
    ).toMatchObject({ ok: true, value: { targetId: 2n, activated: false, captured: true } });

    expect(
      router.move({
        kind: "pointer",
        pointerId: 3,
        phase: "move",
        column: 7,
        row: 0,
        gesture: "drag",
        button: "primary",
      }),
    ).toMatchObject({ ok: true, value: { targetId: null } });

    const cancelPress = router.press({
      kind: "pointer",
      pointerId: 4,
      phase: "press",
      column: 3,
      row: 0,
      gesture: "activate",
      button: "primary",
    });
    expect(cancelPress).toMatchObject({ ok: true });
    expect(router.cancel(4)).toMatchObject({
      ok: true,
      value: { targetId: 2n, cancelled: true, event: { event: { kind: "pointer" } } },
    });
  });

  it("activates a nested owner when press and release land on different children", () => {
    const hitTester = new HitTester();
    expect(
      hitTester.replace([
        {
          targetId: 2n,
          ownerId: 1n,
          rect: { column: 0, row: 0, width: 2, height: 1 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
        {
          targetId: 3n,
          ownerId: 1n,
          rect: { column: 2, row: 0, width: 2, height: 1 },
          layer: "content",
          paintOrder: 1,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toEqual({ ok: true, value: true });
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(2n, 1n)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(3n, 1n)).ok).toBe(true);
    const router = new PointerRouter(hitTester, dispatcher);
    expect(
      router.press({
        kind: "pointer",
        pointerId: 1,
        phase: "press",
        column: 0,
        row: 0,
        gesture: "activate",
        button: "primary",
      }),
    ).toMatchObject({ ok: true, value: { targetId: 2n, ownerId: 1n } });
    expect(
      router.release({
        kind: "pointer",
        pointerId: 1,
        phase: "release",
        column: 2,
        row: 0,
        gesture: "activate",
        button: "primary",
      }),
    ).toMatchObject({
      ok: true,
      value: { targetId: 3n, ownerId: 1n, activated: true, cancelled: false },
    });
  });

  it("filters disabled and inert pointer targets before dispatch", () => {
    const hitTester = new HitTester();
    const dispatcher = new EventDispatcher();
    expect(dispatcher.registerTarget(pointerTarget(1n, null, true)).ok).toBe(true);
    expect(
      hitTester.replace([
        {
          targetId: 1n,
          ownerId: 1n,
          rect: { column: 0, row: 0, width: 2, height: 1 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toEqual({ ok: true, value: true });
    const router = new PointerRouter(hitTester, dispatcher);
    expect(
      router.press({
        kind: "pointer",
        pointerId: 1,
        phase: "press",
        column: 0,
        row: 0,
        gesture: "activate",
        button: "primary",
      }),
    ).toMatchObject({ ok: true, value: { targetId: null, cancelled: false } });

    expect(dispatcher.replaceTargets([pointerTarget(1n, null, false)]).ok).toBe(true);
    expect(
      dispatcher.replaceTargets([
        {
          ...pointerTarget(1n, null),
          pointerEvents: "none",
        },
      ]),
    ).toEqual({ ok: true, value: true });
    expect(
      router.wheel({
        kind: "wheel",
        pointerId: 2,
        column: 0,
        row: 0,
        deltaColumn: 0,
        deltaRow: 1,
      }),
    ).toMatchObject({ ok: true, value: { targetId: null, cancelled: false } });
  });

  it("rejects malformed geometry and duplicate targets with typed errors", () => {
    const hitTester = new HitTester({ maxRegions: 1 });
    const malformed = hitTester.replace([
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 0.5, row: 0, width: 1, height: 1 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]);
    expect(malformed).toMatchObject({ ok: false, error: { code: "interaction-hit-test-invalid" } });

    const dispatcher = new EventDispatcher({ maxTargets: 1 });
    expect(dispatcher.registerTarget(pointerTarget(1n, null)).ok).toBe(true);
    expect(dispatcher.registerTarget(pointerTarget(1n, null))).toMatchObject({
      ok: false,
      error: { code: "interaction-target-invalid" },
    });
    expect(dispatcher.registerTarget(pointerTarget(2n, null))).toMatchObject({
      ok: false,
      error: { code: "interaction-limit-exceeded" },
    });
  });
});
