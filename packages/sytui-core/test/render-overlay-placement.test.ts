import { describe, expect, it } from "vitest";

import { HitTester, renderScene, type SceneRenderResult } from "../src/index.ts";
import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";

const baseLayout = {
  direction: "column" as const,
  gap: 0,
  height: { kind: "fraction" as const, weight: 1 },
  overflow: "clip" as const,
  padding: 0,
  width: { kind: "fraction" as const, weight: 1 },
};

const basePaint = { background: "default", emphasis: [] as const, foreground: "default" };
const baseInteraction = {
  disabled: false,
  focusable: false,
  pointerEvents: "auto" as const,
};

function requireResult(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(`unexpected render failure: ${result.error.code}`);
  return result.value;
}

function sceneForRightEdge(
  columns: number,
  anchor: SceneSnapshot["nodes"][number] = anchorNode(),
): SceneSnapshot {
  const row: SceneSnapshot["nodes"][number] = {
    bindings: [],
    children: ["102", "10"],
    id: "101",
    kind: "View" as const,
    portalTarget: null,
    props: { kind: "view" as const, label: null },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: { ...baseLayout, direction: "row", height: { kind: "cells" as const, value: 1 } },
      paint: basePaint,
    },
  };
  const left: SceneSnapshot["nodes"][number] = {
    bindings: [],
    children: [],
    id: "102",
    kind: "View" as const,
    portalTarget: null,
    props: { kind: "view" as const, label: null },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: {
        ...baseLayout,
        height: { kind: "cells" as const, value: 1 },
        width: { kind: "cells" as const, value: columns - 4 },
      },
      paint: basePaint,
    },
  };
  return scene({
    columns,
    children: ["101", "19"],
    nodes: [
      rootNode(["101", "19"]),
      row,
      left,
      anchor,
      popoverContainerNode(["20"]),
      popoverNode(["10"]),
      textNode(),
    ],
  });
}

function sceneForBottomEdge(rows: number): SceneSnapshot {
  const spacer: SceneSnapshot["nodes"][number] = {
    bindings: [],
    children: [],
    id: "103",
    kind: "View" as const,
    portalTarget: null,
    props: { kind: "view" as const, label: null },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: {
        ...baseLayout,
        height: { kind: "cells" as const, value: rows - 1 },
      },
      paint: basePaint,
    },
  };
  return scene({
    columns: 20,
    children: ["103", "10", "19"],
    nodes: [
      rootNode(["103", "10", "19"]),
      spacer,
      anchorNode(),
      popoverContainerNode(["20"]),
      popoverNode(["10"]),
      textNode(),
    ],
    rows,
  });
}

function scene(options: {
  readonly columns: number;
  readonly children: readonly string[];
  readonly nodes: readonly SceneSnapshot["nodes"][number][];
  readonly rows?: number;
}): SceneSnapshot {
  return {
    baseRevision: null,
    nodes: options.nodes,
    revision: "1",
    roots: [{ nodeId: "100", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [
      {
        columns: options.columns,
        id: "1",
        kind: "fullscreen",
        ownership: "entire-viewport",
        rows: options.rows ?? 8,
      },
    ],
  };
}

function rootNode(children: readonly string[]): SceneSnapshot["nodes"][number] {
  return {
    bindings: [],
    children,
    id: "100",
    kind: "View",
    portalTarget: null,
    props: { kind: "view", label: null },
    semantics: null,
    style: { interaction: baseInteraction, layout: baseLayout, paint: basePaint },
  };
}

function anchorNode(): SceneSnapshot["nodes"][number] {
  return {
    bindings: [],
    children: [],
    id: "10",
    kind: "View",
    portalTarget: null,
    props: { kind: "view", label: "anchor" },
    semantics: {
      description: null,
      live: "off",
      name: "anchor",
      relationships: [],
      role: "button",
      sensitive: false,
      state: { checked: null, disabled: false, expanded: null, selected: false },
      value: null,
    },
    style: {
      interaction: { ...baseInteraction, focusable: true },
      layout: {
        ...baseLayout,
        height: { kind: "cells", value: 1 },
        width: { kind: "cells", value: 4 },
      },
      paint: basePaint,
    },
  };
}

function popoverNode(relationships: readonly string[]): SceneSnapshot["nodes"][number] {
  return {
    bindings: [],
    children: ["21"],
    id: "20",
    kind: "Overlay",
    portalTarget: null,
    props: { kind: "overlay", layer: "popover" },
    anchorId: "10",
    semantics: {
      description: null,
      live: "off",
      name: "popover",
      relationships,
      role: "menu",
      sensitive: false,
      state: { checked: null, disabled: false, expanded: true, selected: false },
      value: null,
    },
    style: {
      interaction: { ...baseInteraction, focusable: true },
      layout: {
        ...baseLayout,
        height: { kind: "cells", value: 2 },
        width: { kind: "cells", value: 8 },
      },
      paint: { ...basePaint, background: "blue" },
    },
  };
}

function popoverContainerNode(children: readonly string[]): SceneSnapshot["nodes"][number] {
  return {
    bindings: [],
    children,
    id: "19",
    kind: "Overlay",
    portalTarget: null,
    props: { kind: "overlay", layer: "popover" },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: {
        ...baseLayout,
        height: { kind: "percent", basisPoints: 10_000 },
        width: { kind: "percent", basisPoints: 10_000 },
      },
      paint: basePaint,
    },
  };
}

function textNode(): SceneSnapshot["nodes"][number] {
  return {
    bindings: [],
    children: [],
    id: "21",
    kind: "Text",
    portalTarget: null,
    props: { kind: "text", selectable: false, text: "menu" },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: { ...baseLayout, height: { kind: "auto" } },
      paint: basePaint,
    },
  };
}

describe("render overlay placement", () => {
  it.each([20, 40, 80, 120])(
    "shifts a popover into the viewport and preserves frame, hit, and focus artifacts at %d columns",
    (columns) => {
      const result = requireResult(
        renderScene(sceneForRightEdge(columns), {
          focusedNodeId: "20",
          viewport: { columns, rows: 8 },
        }),
      );
      const placement = result.layout.placements.find((entry) => entry.id === "20");
      expect(placement?.rect).toEqual({ height: 2, width: 8, x: columns - 8, y: 2 });
      expect(result.frame.cells).toHaveLength(columns * 8);
      expect(result.frame.spans.some((span) => span.text.trim().length > 0)).toBe(true);
      expect(result.focusOrder).toContain(20n);
      const region = result.hitRegions.find((entry) => entry.targetId === 20n);
      expect(region).toMatchObject({
        clipRect: { column: columns - 8, row: 2, width: 8, height: 2 },
        rect: { column: columns - 8, row: 2, width: 8, height: 2 },
      });
      const hitTester = new HitTester();
      expect(hitTester.replace(result.hitRegions)).toEqual({ ok: true, value: true });
      expect(hitTester.hitTest(columns - 8, 3)).toMatchObject({
        ok: true,
        value: { targetId: 20n },
      });
    },
  );

  it.each([20, 40, 80, 120])(
    "flips above a bottom-edge anchor after resize at %d columns",
    (columns) => {
      const result = requireResult(
        renderScene(sceneForBottomEdge(8), {
          focusedNodeId: "20",
          viewport: { columns, rows: 8 },
        }),
      );
      const placement = result.layout.placements.find((entry) => entry.id === "20");
      expect(placement?.rect).toEqual({ height: 2, width: 8, x: 0, y: 4 });
      expect(result.frame.cells).toHaveLength(columns * 8);
      expect(result.hitRegions.some((entry) => entry.targetId === 20n)).toBe(true);
      expect(result.focusOrder).toContain(20n);
    },
  );

  it("hides an anchored surface when its admitted anchor is not visible", () => {
    const hiddenAnchor = {
      ...anchorNode(),
      style: {
        ...anchorNode().style,
        layout: { ...anchorNode().style.layout, height: { kind: "cells" as const, value: 0 } },
      },
    };
    const result = requireResult(
      renderScene(sceneForRightEdge(20, hiddenAnchor), {
        focusedNodeId: "20",
        viewport: { columns: 20, rows: 8 },
      }),
    );
    const placement = result.layout.placements.find((entry) => entry.id === "20");
    expect(placement).toMatchObject({ clippedRect: null, visible: false });
    expect(result.hitRegions.some((entry) => entry.targetId === 20n)).toBe(false);
    expect(result.focusOrder).not.toContain(20n);
    expect(result.frame.spans.some((span) => span.text.trim().length > 0)).toBe(false);
  });
});
