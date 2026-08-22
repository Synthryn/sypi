import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, createStyleStateSnapshot, type StyleTheme } from "@sytui/core";
import { Text, View, jsx, jsxs, renderElement, type RenderedElement } from "../src/index.ts";

const theme: StyleTheme = {
  ...DEFAULT_THEME,
  id: "style-state-frame-test",
  recipes: {
    stateful: {
      base: { paint: { background: "surface", foreground: "text" } },
      variants: [
        { when: { state: { focus: true } }, style: { paint: { background: "focus" } } },
        { when: { state: { selected: true } }, style: { paint: { background: "selection" } } },
        { when: { state: { disabled: true } }, style: { paint: { foreground: "muted" } } },
      ],
    },
  },
};

const options = {
  baseRevision: null,
  revision: 1n,
  sessionGeneration: 1n,
  theme,
  viewport: { columns: 48, rows: 3 },
} as const;

const element = jsxs(View, {
  style: { layout: { direction: "row" } },
  children: [
    jsx(Text, {
      id: "focus",
      style: { interaction: { focusable: true }, recipe: "stateful" },
      text: "focus",
    }),
    jsx(Text, {
      id: "selected",
      style: { interaction: { focusable: true }, recipe: "stateful" },
      text: "selected",
    }),
    jsx(Text, {
      id: "disabled",
      style: { interaction: { disabled: true }, recipe: "stateful" },
      text: "disabled",
    }),
  ],
});

function requireRendered(result: ReturnType<typeof renderElement>): RenderedElement {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function nodeId(rendered: RenderedElement, id: string): bigint {
  const node = rendered.scene.nodes.find(
    (candidate) =>
      candidate.id !== "0" &&
      candidate.semantics === null &&
      candidate.props.kind === "text" &&
      candidate.props.text === id,
  );
  if (node === undefined) throw new Error(`text node ${id} missing`);
  return BigInt(node.id);
}

describe("stateful recipe frame projection", () => {
  it("lowers committed interaction state into focus, selected, and disabled paints", () => {
    const baseline = requireRendered(renderElement(element, options));
    const focusId = nodeId(baseline, "focus");
    const selectedId = nodeId(baseline, "selected");
    const styleState = createStyleStateSnapshot({
      focusedNodeId: focusId,
      interaction: baseline.interaction,
      selectedNodeIds: [selectedId],
    });
    const rendered = requireRendered(
      renderElement(element, { ...options, focusedNodeId: focusId, styleState }),
    );

    expect(rendered.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "yellow" }),
    );
    expect(rendered.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "blue" }),
    );
    expect(rendered.cellFrame.styles).toContainEqual(
      expect.objectContaining({ foreground: "cyan" }),
    );
    expect(
      rendered.interaction.targets.find((target) => target.nodeId === nodeId(rendered, "disabled")),
    ).toMatchObject({
      disabled: true,
      pointerEvents: "none",
    });
  });

  it("retains stateful emphasis while lowering colors for ASCII and NO_COLOR", () => {
    const baseline = requireRendered(renderElement(element, options));
    const focusId = nodeId(baseline, "focus");
    const styleState = createStyleStateSnapshot({
      focusedNodeId: focusId,
      interaction: baseline.interaction,
    });
    const rendered = requireRendered(
      renderElement(element, {
        ...options,
        focusedNodeId: focusId,
        styleEnvironment: { ascii: true, noColor: true },
        styleState,
      }),
    );

    expect(rendered.result.styleEnvironment).toMatchObject({ ascii: true, noColor: true });
    expect(rendered.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "default", foreground: "default" }),
    );
  });
});
