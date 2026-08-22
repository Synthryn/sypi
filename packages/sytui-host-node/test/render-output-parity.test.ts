import { describe, expect, it } from "vitest";

import {
  createInputInteractionArtifactSnapshot,
  InputInteractionHost,
  type InputInteractionArtifactPreparation,
  type InputInteractionReceipt,
  type InputMouseEvent,
} from "../src/index.ts";
import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  renderScene,
  type SceneRenderResult,
} from "@sytui/core";
import {
  SYTUI_CORE_REVISION,
  type ActionBinding,
  type SceneNode,
  type SceneSnapshot,
  type SemanticInput,
} from "@sytui/spec";

const layout = Object.freeze({
  direction: "column" as const,
  gap: 0,
  height: Object.freeze({ kind: "fraction" as const, weight: 1 }),
  overflow: "clip" as const,
  padding: 0,
  width: Object.freeze({ kind: "fraction" as const, weight: 1 }),
});

const fullWidth = Object.freeze({ kind: "fraction" as const, weight: 1 });
const fourCells = Object.freeze({ kind: "cells" as const, value: 4 });
const twoCells = Object.freeze({ kind: "cells" as const, value: 2 });
const paint = Object.freeze({
  background: "default",
  emphasis: Object.freeze([] as const),
  foreground: "default",
});

function semantics(role: SemanticInput["role"], name: string, disabled = false): SemanticInput {
  return {
    description: null,
    live: "off",
    name,
    relationships: [],
    role,
    sensitive: false,
    state: { checked: null, disabled, expanded: null, selected: false },
    value: null,
  };
}

function binding(commandId: string, actionId: string, keyName: string): ActionBinding {
  return {
    actionId,
    commandId,
    disabled: false,
    keyboardRoutes: [{ keys: [keyName] }],
    pointerRoutes: [{ button: "primary", gesture: "activate" }],
    title: commandId,
  };
}

function node(
  id: string,
  kind: SceneNode["kind"],
  children: readonly string[],
  props: SceneNode["props"],
  style: SceneNode["style"],
  nodeSemantics: SceneNode["semantics"] = null,
  bindings: readonly ActionBinding[] = [],
): SceneNode {
  return {
    bindings,
    children,
    id,
    kind,
    portalTarget: null,
    props,
    semantics: nodeSemantics,
    style,
  };
}

function interactionStyle(
  disabled = false,
  focusable = false,
  pointerEvents: "auto" | "none" = "auto",
): SceneNode["style"]["interaction"] {
  return { disabled, focusable, pointerEvents };
}

function buttonStyle(
  width: SceneNode["style"]["layout"]["width"],
  interaction: SceneNode["style"]["interaction"],
): SceneNode["style"] {
  return {
    interaction,
    layout: { ...layout, height: fullWidth, width },
    paint,
  };
}

function parityScene(): SceneSnapshot {
  const enabled = node(
    "10",
    "View",
    [],
    { kind: "view", label: null },
    buttonStyle(fourCells, interactionStyle(false, true)),
    semantics("button", "run"),
    [binding("run", "10", "b")],
  );
  const disabled = node(
    "11",
    "View",
    [],
    { kind: "view", label: null },
    buttonStyle(fourCells, interactionStyle(true, true)),
    semantics("button", "disabled", true),
    [binding("disabled", "11", "d")],
  );
  const inert = node(
    "12",
    "View",
    [],
    { kind: "view", label: null },
    buttonStyle(fourCells, interactionStyle(false, false, "none")),
    semantics("button", "inert"),
    [binding("inert", "12", "i")],
  );
  const modalButton = node(
    "21",
    "View",
    [],
    { kind: "view", label: null },
    buttonStyle(twoCells, interactionStyle(false, true)),
    semantics("button", "confirm"),
    [binding("confirm", "21", "enter")],
  );
  const content = node(
    "2",
    "View",
    ["12", "11", "10"],
    { kind: "view", label: null },
    {
      interaction: interactionStyle(),
      layout: { ...layout, direction: "row", height: fullWidth, width: fullWidth },
      paint,
    },
  );
  const modal = node(
    "20",
    "Overlay",
    ["21"],
    { kind: "overlay", layer: "modal" },
    {
      interaction: interactionStyle(),
      layout: { ...layout, height: twoCells, width: twoCells },
      paint,
    },
    semantics("dialog", "confirmation"),
  );
  const root = node(
    "1",
    "View",
    ["2", "20"],
    { kind: "view", label: null },
    { interaction: interactionStyle(), layout, paint },
  );
  return {
    baseRevision: null,
    nodes: [root, content, inert, disabled, enabled, modal, modalButton],
    revision: "7",
    roots: [{ nodeId: "1", surfaceId: "1" }],
    sessionGeneration: "3",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [{ columns: 20, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 4 }],
  };
}

function requireRender(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(`unexpected render failure: ${result.error.code}`);
  return result.value;
}

function requireReceipt(
  result: ReturnType<InputInteractionHost["dispatch"]>,
): InputInteractionReceipt {
  if (!result.ok) throw new Error(`unexpected dispatch failure: ${result.error.code}`);
  return result.value;
}

function keyStroke(keyName: string): Parameters<InputInteractionHost["dispatch"]>[0] {
  return { key: keyName, modifiers: [], routeGeneration: "1", type: "key" };
}

function mouse(action: InputMouseEvent["action"], column: number): InputMouseEvent {
  return {
    action,
    button: "primary",
    column,
    delta: 0,
    modifiers: [],
    row: 0,
    routeGeneration: "1",
    type: "mouse",
  };
}

function click(host: InputInteractionHost, column: number): InputInteractionReceipt {
  requireReceipt(host.dispatch(mouse("press", column)));
  return requireReceipt(host.dispatch(mouse("release", column)));
}

function requirePreparation(
  host: InputInteractionHost,
  artifacts: ReturnType<typeof createInputInteractionArtifactSnapshot>,
): InputInteractionArtifactPreparation {
  const result = host.prepareArtifacts(artifacts);
  if (!result.ok) throw new Error(`unexpected preparation failure: ${result.error.code}`);
  return result.value;
}

describe("canonical render output interaction parity", () => {
  it("drives the same accessibility, hit, focus, and keyboard/mouse actions", () => {
    const rendered = requireRender(
      renderScene(parityScene(), {
        focusedNodeId: "10",
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const canonical = createInputInteractionArtifactSnapshot(rendered);

    expect(rendered.focusOrder).toEqual([10n, 21n]);
    expect(rendered.focusScopes).toEqual([
      { id: "root", nodeIds: [10n] },
      { id: "modal", modal: true, nodeIds: [21n], parentId: "root" },
    ]);
    expect(rendered.accessibility.focusedNodeId).toBe("10");
    expect(rendered.accessibility.nodes.find((entry) => entry.id === "11")).toMatchObject({
      role: "button",
      state: { disabled: true },
    });
    expect(rendered.targets.find((entry) => entry.nodeId === 11n)).toMatchObject({
      disabled: true,
      focusable: false,
      pointerEvents: "none",
      visible: true,
    });
    expect(rendered.targets.find((entry) => entry.nodeId === 12n)).toMatchObject({
      disabled: false,
      focusable: false,
      pointerEvents: "none",
      visible: true,
    });
    expect(rendered.hitRegions.find((entry) => entry.targetId === 11n)).toMatchObject({
      disabled: true,
      pointerEvents: "none",
    });
    expect(rendered.hitRegions.find((entry) => entry.targetId === 12n)).toMatchObject({
      pointerEvents: "none",
    });

    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    const invocations: string[] = [];
    const host = new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: (invocation) => {
        invocations.push(`${invocation.commandId}:${invocation.inputRoute}`);
      },
    });
    const preparation = requirePreparation(host, canonical);
    expect(host.commitArtifacts(preparation)).toEqual({ ok: true, value: true });
    expect(host.artifacts).toEqual(canonical);
    expect(host.artifacts).toMatchObject({
      accessibility: rendered.accessibility,
      bindings: rendered.bindings,
      focusOrder: rendered.focusOrder,
      focusScopes: rendered.focusScopes,
      hitRegions: rendered.hitRegions,
      targets: rendered.targets,
    });
    expect(focus.state).toMatchObject({ focusedNodeId: 21n, modalScopeIds: ["modal"] });

    expect(requireReceipt(host.dispatch(keyStroke("b")))).toMatchObject({
      handled: false,
      route: "keyboard",
      targetId: 21n,
    });
    expect(click(host, 9)).toMatchObject({ handled: false, route: "pointer", targetId: null });
    expect(invocations).toEqual([]);

    expect(requireReceipt(host.dispatch(keyStroke("enter")))).toMatchObject({
      command: { commandId: "confirm", inputRoute: "keyboard", targetId: 21n },
      handled: true,
      route: "keyboard",
      targetId: 21n,
    });
    expect(click(host, 0)).toMatchObject({
      command: { commandId: "confirm", inputRoute: "pointer", targetId: 21n },
      handled: true,
      route: "pointer",
      targetId: 21n,
    });
    expect(invocations).toEqual(["confirm:keyboard", "confirm:pointer"]);

    expect(focus.popModal()).toEqual({ ok: true, value: 10n });
    expect(focus.state).toMatchObject({ focusedNodeId: 10n, modalScopeIds: [] });
    expect(requireReceipt(host.dispatch(keyStroke("b")))).toMatchObject({
      command: { commandId: "run", inputRoute: "keyboard", targetId: 10n },
      handled: true,
      route: "keyboard",
      targetId: 10n,
    });
    expect(click(host, 9)).toMatchObject({
      command: { commandId: "run", inputRoute: "pointer", targetId: 10n },
      handled: true,
      route: "pointer",
      targetId: 10n,
    });
    expect(click(host, 5)).toMatchObject({ handled: false, route: "pointer", targetId: null });
    expect(click(host, 3)).toMatchObject({ handled: false, route: "pointer", targetId: null });
    expect(requireReceipt(host.dispatch(keyStroke("d")))).toMatchObject({
      command: null,
      handled: false,
      route: "keyboard",
    });
    expect(requireReceipt(host.dispatch(keyStroke("i")))).toMatchObject({
      command: null,
      handled: false,
      route: "keyboard",
    });
    expect(invocations).toEqual([
      "confirm:keyboard",
      "confirm:pointer",
      "run:keyboard",
      "run:pointer",
    ]);
  });
});
