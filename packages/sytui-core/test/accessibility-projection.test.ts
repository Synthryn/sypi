import { describe, expect, it } from "vitest";

import { renderScene, type SceneRenderResult } from "../src/index.ts";
import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";
import { buildAccessibility } from "../src/render-interaction.ts";
import { type LayoutResult } from "../src/layout.ts";

const layout = Object.freeze({
  direction: "column" as const,
  gap: 0,
  height: Object.freeze({ kind: "fraction" as const, weight: 1 }),
  overflow: "clip" as const,
  padding: 0,
  width: Object.freeze({ kind: "fraction" as const, weight: 1 }),
});

const paint = Object.freeze({
  background: "default",
  emphasis: Object.freeze([] as const),
  foreground: "default",
});

const passiveInteraction = Object.freeze({
  disabled: false,
  focusable: false,
  pointerEvents: "auto" as const,
});

const focusableInteraction = Object.freeze({
  disabled: false,
  focusable: true,
  pointerEvents: "auto" as const,
});

const state = Object.freeze({
  checked: null,
  disabled: false,
  expanded: null,
  selected: false,
});

function scene(
  revision: string,
  overrides: Readonly<Partial<SceneSnapshot["nodes"][number]["semantics"]>> = {},
): SceneSnapshot {
  const semantics = Object.freeze({
    description: "save the current document",
    live: "off" as const,
    name: "save",
    relationships: Object.freeze([] as const),
    role: "button" as const,
    sensitive: false,
    state,
    value: "ready",
    ...overrides,
  });
  return {
    baseRevision: revision === "1" ? null : String(BigInt(revision) - 1n),
    nodes: [
      {
        bindings: [],
        children: ["2"],
        id: "1",
        kind: "View",
        portalTarget: null,
        props: { kind: "view", label: null },
        semantics: null,
        style: { interaction: passiveInteraction, layout, paint },
      },
      {
        bindings: [],
        children: [],
        id: "2",
        kind: "Text",
        portalTarget: null,
        props: { kind: "text", selectable: true, text: semantics.value ?? "" },
        semantics,
        style: { interaction: focusableInteraction, layout, paint },
      },
    ],
    revision,
    roots: [{ nodeId: "1", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [{ columns: 20, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 4 }],
  };
}

function requireRender(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(`unexpected render failure: ${result.error.code}`);
  return result.value;
}

function accessibilityNode(rendered: SceneRenderResult, id: string) {
  const node = rendered.accessibility.nodes.find((candidate) => candidate.id === id);
  if (node === undefined) throw new Error(`missing accessibility node ${id}`);
  return node;
}

const projectionLayout: LayoutResult = {
  activeConditions: [],
  canonicalJson: "{}",
  diagnostics: [],
  placements: [],
  semanticHash: "test",
  viewport: { columns: 20, rows: 4 },
};

function directAccessibilityNode(source: SceneSnapshot, id: string) {
  const result = buildAccessibility(
    source,
    projectionLayout,
    new Map(source.nodes.map((node) => [node.id, node] as const)),
    null,
  );
  if (!result.ok) throw new Error(`unexpected accessibility failure: ${result.error.code}`);
  const node = result.value.nodes.find((candidate) => candidate.id === id);
  if (node === undefined) throw new Error(`missing accessibility node ${id}`);
  return node;
}

function sceneWithBinding(
  source: SceneSnapshot,
  binding: SceneSnapshot["nodes"][number]["bindings"][number],
): SceneSnapshot {
  return {
    ...source,
    nodes: source.nodes.map((node) => (node.id === "2" ? { ...node, bindings: [binding] } : node)),
  };
}

function disabledBindingScene(): Readonly<{
  readonly scene: SceneSnapshot;
  readonly nodeId: string;
}> {
  const source = scene("1");
  const semantic = source.nodes.find((node) => node.id === "2");
  if (semantic === undefined) throw new Error("missing semantic node");
  const binding = {
    actionId: "9",
    commandId: "save",
    disabled: false,
    keyboardRoutes: [{ keys: ["Enter"] }],
    pointerRoutes: [{ button: "primary" as const, gesture: "activate" as const }],
    title: "save",
  };
  return {
    nodeId: semantic.id,
    scene: {
      ...source,
      nodes: source.nodes.map((node) =>
        node.id === semantic.id
          ? {
              ...node,
              bindings: [binding],
              style: {
                ...node.style,
                interaction: { ...node.style.interaction, disabled: true },
              },
            }
          : node,
      ),
    },
  };
}

describe("scene accessibility projection", () => {
  it("publishes current scene names, roles, values, and states with the frame revision", () => {
    const initial = requireRender(
      renderScene(scene("1"), { focusedNodeId: "2", viewport: { columns: 20, rows: 4 } }),
    );
    const initialNode = accessibilityNode(initial, "2");

    expect(initial.frame.sceneRevision).toBe("1");
    expect(initial.accessibility.revision).toBe("1");
    expect(initial.accessibility.focusedNodeId).toBe("2");
    expect(initialNode).toMatchObject({
      name: "save",
      role: "button",
      value: "ready",
      state: { disabled: false, selected: false },
    });

    const updated = requireRender(
      renderScene(
        scene("2", {
          name: "saved",
          role: "status",
          state: Object.freeze({ ...state, disabled: true, selected: true }),
          value: "complete",
        }),
        { focusedNodeId: null, viewport: { columns: 20, rows: 4 } },
      ),
    );
    const updatedNode = accessibilityNode(updated, "2");

    expect(updated.frame.sceneRevision).toBe("2");
    expect(updated.accessibility.revision).toBe("2");
    expect(updated.accessibility.focusedNodeId).toBeNull();
    expect(updatedNode).toMatchObject({
      name: "saved",
      role: "status",
      value: "complete",
      state: { disabled: true, selected: true },
    });
    expect(updatedNode.name).not.toBe(initialNode.name);
    expect(updatedNode.role).not.toBe(initialNode.role);
    expect(updatedNode.value).not.toBe(initialNode.value);
    expect(updatedNode.state).not.toEqual(initialNode.state);
  });

  it("keeps disabled style state and action availability aligned", () => {
    const { nodeId, scene: disabled } = disabledBindingScene();

    const rendered = requireRender(
      renderScene(disabled, { focusedNodeId: nodeId, viewport: { columns: 20, rows: 4 } }),
    );
    const node = accessibilityNode(rendered, nodeId);

    expect(node.state.disabled).toBe(true);
    expect(node.actions).toEqual([]);
  });

  it("publishes activation for an enabled keyboard-only binding", () => {
    const binding = {
      actionId: "9",
      commandId: "save",
      disabled: false,
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [],
      title: "save",
    };

    expect(directAccessibilityNode(sceneWithBinding(scene("1"), binding), "2").actions).toContain(
      "activate",
    );
  });

  it("publishes activation for an enabled pointer-only binding", () => {
    const binding = {
      actionId: "9",
      commandId: "save",
      disabled: false,
      keyboardRoutes: [],
      pointerRoutes: [{ button: "primary" as const, gesture: "activate" as const }],
      title: "save",
    };

    expect(directAccessibilityNode(sceneWithBinding(scene("1"), binding), "2").actions).toContain(
      "activate",
    );
  });
});
