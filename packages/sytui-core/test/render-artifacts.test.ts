import { describe, expect, it } from "vitest";

import { CommandRegistry, renderScene, type CommandContext } from "../src/index.ts";
import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";

function requireRender(result: ReturnType<typeof renderScene>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireNode(sceneValue: SceneSnapshot, index: number): SceneSnapshot["nodes"][number] {
  const node = sceneValue.nodes[index];
  if (node === undefined) throw new Error(`missing scene node ${index}`);
  return node;
}

const layout = {
  direction: "column" as const,
  gap: 0,
  height: { kind: "fraction" as const, weight: 1 },
  overflow: "clip" as const,
  padding: 0,
  width: { kind: "fraction" as const, weight: 1 },
};

const scene: SceneSnapshot = {
  baseRevision: null,
  nodes: [
    {
      bindings: [],
      children: ["2"],
      id: "1",
      kind: "View",
      portalTarget: null,
      props: { kind: "view", label: null },
      semantics: null,
      style: {
        interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
        layout,
        paint: { background: "default", emphasis: [], foreground: "default" },
      },
    },
    {
      bindings: [
        {
          actionId: "42",
          commandId: "button.activate",
          disabled: false,
          keyboardRoutes: [{ keys: ["Enter"] }],
          pointerRoutes: [{ button: "primary", gesture: "activate" }],
          title: "activate",
        },
      ],
      children: [],
      id: "2",
      kind: "View",
      portalTarget: null,
      props: { kind: "view", label: "Run" },
      semantics: {
        description: null,
        live: "off",
        name: "Run",
        relationships: [],
        role: "button",
        sensitive: false,
        state: { checked: null, disabled: false, expanded: null, selected: false },
        value: null,
      },
      style: {
        interaction: { disabled: false, focusable: true, pointerEvents: "auto" },
        layout,
        paint: { background: "default", emphasis: [], foreground: "default" },
      },
    },
  ],
  revision: "3",
  roots: [{ nodeId: "1", surfaceId: "1" }],
  sessionGeneration: "7",
  spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
  surfaces: [{ columns: 20, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 4 }],
};

describe("complete scene render artifacts", () => {
  it("publishes targets, ancestry, and command definitions with one layout", () => {
    const rendered = requireRender(renderScene(scene, { viewport: { columns: 20, rows: 4 } }));

    expect(rendered.targets).toMatchObject([
      { nodeId: 1n, parentId: null },
      { nodeId: 2n, parentId: 1n, focusable: true, visible: true },
    ]);
    expect(rendered.parents).toEqual([
      { childId: 1n, parentId: null },
      { childId: 2n, parentId: 1n },
    ]);
    expect(rendered.bindings).toMatchObject([
      {
        actionId: 42n,
        id: "button.activate",
        targetId: 2n,
        title: "activate",
      },
    ]);
    expect(rendered.focusOrder).toEqual([2n]);
    expect(rendered.accessibility.revision).toBe("3");
    expect(rendered.frame.sceneRevision).toBe("3");
  });

  it("keeps duplicate authored commands distinct while preserving semantic mapping", () => {
    const second = requireNode(scene, 1);
    const duplicate: SceneSnapshot = {
      ...scene,
      nodes: [
        { ...scene.nodes[0], children: ["2", "3"] },
        second,
        {
          ...second,
          bindings: [
            {
              ...second.bindings[0],
              actionId: "43",
            },
          ],
          id: "3",
        },
      ],
    };
    const rendered = requireRender(renderScene(duplicate, { viewport: { columns: 20, rows: 4 } }));

    expect(rendered.bindings.map((binding) => binding.id)).toEqual([
      "button.activate",
      "button.activate@3.43",
    ]);
    expect(rendered.commandTargets).toEqual([
      {
        actionId: 42n,
        commandId: "button.activate",
        nodeId: 2n,
        semanticCommandId: "button.activate",
      },
      {
        actionId: 43n,
        commandId: "button.activate@3.43",
        nodeId: 3n,
        semanticCommandId: "button.activate",
      },
    ]);

    const commands = new CommandRegistry();
    expect(commands.replace(rendered.bindings)).toEqual({ ok: true, value: true });
    const context: CommandContext = {
      focusedNodeId: 3n,
      inputRoute: "keyboard",
      modalScopeId: null,
      selectedNodeIds: [],
    };
    const invocation = commands.dispatch(
      { kind: "keyboard", sequence: [{ key: "Enter" }], targetId: 3n },
      context,
    );
    expect(invocation).toMatchObject({
      ok: true,
      value: { actionId: "43", commandId: "button.activate@3.43", targetId: 3n },
    });
    const target = rendered.commandTargets.find(
      (candidate) => candidate.commandId === "button.activate@3.43",
    );
    expect(target).toMatchObject({
      actionId: 43n,
      nodeId: 3n,
      semanticCommandId: "button.activate",
    });
  });

  it("avoids command-ID collisions without losing semantic callback identity", () => {
    const second = requireNode(scene, 1);
    const collision: SceneSnapshot = {
      ...scene,
      nodes: [
        { ...scene.nodes[0], children: ["2", "3"] },
        second,
        {
          ...second,
          id: "3",
          bindings: [
            {
              ...second.bindings[0],
              actionId: "44",
              commandId: "button.activate@3.43",
            },
            { ...second.bindings[0], actionId: "43" },
          ],
        },
      ],
    };

    const rendered = requireRender(renderScene(collision, { viewport: { columns: 20, rows: 4 } }));
    const ids = rendered.bindings.map((binding) => binding.id);

    expect(ids).toEqual(["button.activate", "button.activate@3.43", "button.activate@3.43.2"]);
    expect(rendered.commandTargets.at(-1)).toMatchObject({
      actionId: 43n,
      commandId: "button.activate@3.43.2",
      nodeId: 3n,
      semanticCommandId: "button.activate",
    });

    const commands = new CommandRegistry();
    expect(commands.replace(rendered.bindings)).toEqual({ ok: true, value: true });
  });

  it("keeps generated command IDs within the registry limit", () => {
    const longCommandId = "x".repeat(128);
    const second = requireNode(scene, 1);
    const longDuplicate: SceneSnapshot = {
      ...scene,
      nodes: [
        { ...scene.nodes[0], children: ["2", "3"] },
        {
          ...second,
          bindings: [{ ...second.bindings[0], commandId: longCommandId }],
        },
        {
          ...second,
          id: "3",
          bindings: [{ ...second.bindings[0], actionId: "43", commandId: longCommandId }],
        },
      ],
    };

    const rendered = requireRender(
      renderScene(longDuplicate, { viewport: { columns: 20, rows: 4 } }),
    );

    expect(rendered.bindings.map((binding) => binding.id)).toEqual([longCommandId, "sytui@3.43"]);
    expect(rendered.commandTargets.at(-1)).toMatchObject({
      actionId: 43n,
      commandId: "sytui@3.43",
      nodeId: 3n,
      semanticCommandId: longCommandId,
    });
    const commands = new CommandRegistry();
    expect(commands.replace(rendered.bindings)).toEqual({ ok: true, value: true });
  });
});
