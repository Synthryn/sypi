import { DEFAULT_THEME, renderScene } from "@sytui/core";
import { describe, expect, it } from "vitest";
import { tryMountSolid, type SolidRenderContext } from "../src/index.ts";

const viewport = { columns: 20, rows: 4 } as const;
const theme = {
  ...DEFAULT_THEME,
  id: "solid-adapter-conformance",
  glyphs: {
    ...DEFAULT_THEME.glyphs,
    horizontal: { unicode: "╸", ascii: "=" },
  },
};
const inputSelection = { cursor: 2 } as const;

function requireMount(result: ReturnType<typeof tryMountSolid>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireValue<Value>(value: Value | null, label: string): Value {
  if (value === null) throw new Error(label);
  return value;
}

function requireRender(result: ReturnType<typeof renderScene>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function conformanceComponent(_: unknown, context: SolidRenderContext) {
  const root = context.createElement("view");
  context.setProp(root, "id", 1n);

  const divider = context.createElement("text");
  context.setProp(divider, "id", 2n);
  context.setProp(divider, "text", "────");
  context.setProp(divider, "glyph", "horizontal");
  context.setProp(divider, "semantics", {
    role: "status",
    name: "divider",
    state: { disabled: false, selected: false },
  });
  context.setProp(divider, "bindings", [{ commandId: "conformance.activate", title: "activate" }]);
  context.insertNode(root, divider);

  const input = context.createElement("input");
  context.setProp(input, "id", 3n);
  context.setProp(input, "value", "a界b");
  context.setProp(input, "semantics", {
    role: "textbox",
    name: "editor",
    state: { disabled: false, selected: false },
  });
  context.insertNode(root, input);
  return root;
}

describe("SyTUI Solid adapter conformance vector", () => {
  it("forwards theme, input, semantic, frame, and interaction options to core", () => {
    const mounted = requireMount(
      tryMountSolid(conformanceComponent, {
        focusedNodeId: 3n,
        inputSelection,
        theme,
        viewport,
      }),
    );
    const transaction = requireValue(mounted.transaction, "Solid transaction missing");

    const expected = requireRender(
      renderScene(transaction.scene, {
        focusedNodeId: 3n,
        inputSelection,
        theme,
        viewport,
      }),
    );

    expect(transaction.accessibility).toEqual(expected.accessibility);
    expect(transaction.cellFrame).toEqual(expected.frame);
    expect(transaction.interaction).toEqual({
      bindings: expected.bindings,
      commandTargets: expected.commandTargets,
      focusOrder: expected.focusOrder,
      focusScopes: expected.focusScopes,
      hitRegions: expected.hitRegions,
      parents: expected.parents,
      targets: expected.targets,
    });
    expect(transaction.accessibility.focusedNodeId).toBe("3");
    expect(transaction.cellFrame.cursor).toMatchObject({
      column: 3,
      row: 1,
      shape: "bar",
      visible: true,
    });
    expect(transaction.cellFrame.spans.map((span) => span.text).join("")).toContain("╸╸╸╸");

    expect(mounted.dispose()).toEqual({ ok: true, value: null });
  });
});
