import { DEFAULT_THEME, renderScene } from "@sytui/core";
import { defineComponent, h } from "vue";
import { describe, expect, it } from "vitest";
import { tryMountVue } from "../src/index.ts";

const viewport = { columns: 20, rows: 4 } as const;
const theme = {
  ...DEFAULT_THEME,
  id: "vue-adapter-conformance",
  glyphs: {
    ...DEFAULT_THEME.glyphs,
    horizontal: { unicode: "╸", ascii: "=" },
  },
};
const inputSelection = { cursor: 2 } as const;

function requireMount(result: ReturnType<typeof tryMountVue>) {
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

const ConformanceComponent = defineComponent({
  name: "ConformanceComponent",
  setup() {
    return () =>
      h("view", { id: 1n }, [
        h("text", {
          id: 2n,
          text: "────",
          glyph: "horizontal",
          semantics: {
            role: "status",
            name: "divider",
            state: { disabled: false, selected: false },
          },
          bindings: [{ commandId: "conformance.activate", title: "activate" }],
        }),
        h("input", {
          id: 3n,
          value: "a界b",
          semantics: {
            role: "textbox",
            name: "editor",
            state: { disabled: false, selected: false },
          },
        }),
      ]);
  },
});

describe("SyTUI Vue adapter conformance vector", () => {
  it("forwards theme, input, semantic, frame, and interaction options to core", () => {
    const mounted = requireMount(
      tryMountVue(ConformanceComponent, {
        focusedNodeId: 3n,
        inputSelection,
        theme,
        viewport,
      }),
    );
    const transaction = requireValue(mounted.transaction, "Vue transaction missing");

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
