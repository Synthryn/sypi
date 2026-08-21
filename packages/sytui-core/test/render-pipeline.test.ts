import { describe, expect, it } from "vitest";

import { renderScene, type SceneRenderResult } from "../src/index.ts";
import type { SceneSnapshot } from "@sytui/spec";

const baseLayout = {
  direction: "column" as const,
  gap: 0,
  height: { kind: "fraction" as const, weight: 1 },
  overflow: "clip" as const,
  padding: 0,
  width: { kind: "fraction" as const, weight: 1 },
};

const basePaint = {
  background: "default",
  emphasis: [] as const,
  foreground: "default",
};

const baseInteraction = {
  disabled: false,
  focusable: false,
  pointerEvents: "auto" as const,
};

const scene: SceneSnapshot = {
  baseRevision: null,
  nodes: [
    {
      bindings: [],
      children: ["11", "12"],
      id: "10",
      kind: "View",
      portalTarget: null,
      props: { kind: "view", label: null },
      semantics: null,
      style: {
        interaction: baseInteraction,
        layout: { ...baseLayout, direction: "row" },
        paint: basePaint,
      },
    },
    {
      bindings: [],
      children: [],
      id: "11",
      kind: "View",
      portalTarget: null,
      props: { kind: "view", label: "Side" },
      semantics: {
        description: null,
        live: "off",
        name: "Sidebar",
        relationships: [],
        role: "region",
        sensitive: false,
        state: { checked: null, disabled: false, expanded: null, selected: false },
        value: null,
      },
      style: {
        interaction: baseInteraction,
        layout: {
          ...baseLayout,
          height: { kind: "fraction", weight: 1 },
          width: { kind: "cells", value: 8 },
        },
        paint: basePaint,
      },
    },
    {
      bindings: [],
      children: ["13"],
      id: "12",
      kind: "View",
      portalTarget: null,
      props: { kind: "view", label: null },
      semantics: null,
      style: {
        interaction: baseInteraction,
        layout: baseLayout,
        paint: basePaint,
      },
    },
    {
      bindings: [],
      children: [],
      id: "13",
      kind: "Text",
      portalTarget: null,
      props: { kind: "text", selectable: true, text: "content 界" },
      semantics: {
        description: null,
        live: "off",
        name: "Content",
        relationships: [],
        role: "status",
        sensitive: false,
        state: { checked: null, disabled: false, expanded: null, selected: false },
        value: null,
      },
      style: {
        interaction: baseInteraction,
        layout: { ...baseLayout, height: { kind: "auto" } },
        paint: { ...basePaint, emphasis: ["bold"], foreground: "cyan" },
      },
    },
  ],
  revision: "2",
  roots: [{ nodeId: "10", surfaceId: "1" }],
  sessionGeneration: "1",
  spec: { contractId: "sytui.core", revision: "0.2" },
  surfaces: [{ columns: 120, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 40 }],
};

function requireResult(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(`unexpected render failure: ${result.error.code}`);
  return result.value;
}

function withSidebarPercent(basisPoints: number): SceneSnapshot {
  return {
    ...scene,
    nodes: scene.nodes.map((node) =>
      node.id === "11"
        ? {
            ...node,
            style: {
              ...node.style,
              layout: { ...node.style.layout, width: { basisPoints, kind: "percent" } },
            },
          }
        : node,
    ),
  };
}

function withLongText(): SceneSnapshot {
  return {
    ...scene,
    nodes: scene.nodes.map((node) =>
      node.id === "13"
        ? { ...node, props: { kind: "text", selectable: true, text: "0123456789".repeat(8) } }
        : node,
    ),
  };
}

function withFocus(): SceneSnapshot {
  return {
    ...scene,
    nodes: scene.nodes.map((node) =>
      node.id === "11"
        ? {
            ...node,
            style: { ...node.style, interaction: { ...node.style.interaction, focusable: true } },
          }
        : node,
    ),
  };
}

function withNestedModal(): SceneSnapshot {
  const modalRoot = {
    bindings: [],
    children: ["31"],
    id: "30",
    kind: "Overlay" as const,
    portalTarget: null,
    props: { kind: "overlay" as const, layer: "modal" as const },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: {
        ...baseLayout,
        height: { kind: "cells" as const, value: 2 },
        width: { kind: "cells" as const, value: 12 },
      },
      paint: { ...basePaint, background: "blue" },
    },
  };
  const modalText = {
    bindings: [],
    children: [],
    id: "31",
    kind: "Text" as const,
    portalTarget: null,
    props: { kind: "text" as const, selectable: true, text: "MODAL" },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: { ...baseLayout, height: { kind: "auto" as const } },
      paint: { ...basePaint, foreground: "white" },
    },
  };
  return {
    ...scene,
    nodes: [
      ...scene.nodes.map((node) =>
        node.id === "10" ? { ...node, children: [...node.children, "30"] } : node,
      ),
      modalRoot,
      modalText,
    ],
  };
}

function withModalSurface(): SceneSnapshot {
  const modalRoot = {
    bindings: [],
    children: ["21"],
    id: "20",
    kind: "Overlay" as const,
    portalTarget: null,
    props: { kind: "overlay" as const, layer: "modal" as const },
    semantics: {
      description: null,
      live: "off" as const,
      name: "Modal",
      relationships: [],
      role: "dialog" as const,
      sensitive: false,
      state: { checked: null, disabled: false, expanded: null, selected: false },
      value: null,
    },
    style: {
      interaction: baseInteraction,
      layout: {
        ...baseLayout,
        direction: "column" as const,
        height: { kind: "cells" as const, value: 4 },
        width: { kind: "cells" as const, value: 20 },
      },
      paint: { ...basePaint, background: "blue" },
    },
  };
  const modalText = {
    bindings: [],
    children: [],
    id: "21",
    kind: "Text" as const,
    portalTarget: null,
    props: { kind: "text" as const, selectable: true, text: "MODAL CONTENT" },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: { ...baseLayout, height: { kind: "auto" as const } },
      paint: { ...basePaint, foreground: "white" },
    },
  };
  return {
    ...scene,
    nodes: [...scene.nodes, modalRoot, modalText],
    roots: [...scene.roots, { nodeId: "20", surfaceId: "2" }],
    surfaces: [
      ...scene.surfaces,
      { columns: 20, id: "2", kind: "fixed", ownership: "owned-region", rows: 4 },
    ],
  };
}

describe("SyTUI scene render pipeline", () => {
  it.each([20, 40, 80, 120])("composes a complete frame at %d columns", (columns) => {
    const result = requireResult(renderScene(scene, { viewport: { columns, rows: 4 } }));
    expect(result.frame.cells).toHaveLength(columns * 4);
    expect(result.frame.frameHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(result.frame.spans.some((span) => span.hitOwner !== null)).toBe(true);
    expect(result.frame.spans.some((span) => span.semanticOwner !== "0")).toBe(true);
    expect(result.layout.placements.find((placement) => placement.id === "11")?.rect).toEqual({
      height: 4,
      width: 8,
      x: 0,
      y: 0,
    });
    expect(result.hitRegions.length).toBeGreaterThan(0);
  });

  it.each([
    [10_000, 20, 20],
    [5_000, 20, 10],
    [1_234, 100, 12],
  ])("converts %d basis points to an exact percentage", (basisPoints, columns, expectedWidth) => {
    const result = requireResult(
      renderScene(withSidebarPercent(basisPoints), { viewport: { columns, rows: 4 } }),
    );
    expect(result.layout.placements.find((placement) => placement.id === "11")?.rect.width).toBe(
      expectedWidth,
    );
  });

  it("uses measured soft-wrap rows without clipping long text", () => {
    const result = requireResult(
      renderScene(withLongText(), { viewport: { columns: 20, rows: 4 } }),
    );
    const textPlacement = result.layout.placements.find((placement) => placement.id === "13");
    expect(textPlacement?.rect.height).toBe(4);
    expect(result.frame.spans.some((span) => span.row > 0)).toBe(true);
  });

  it("derives clip-aware accessibility, focus, and hit artifacts from the same layout", () => {
    const result = requireResult(
      renderScene(withFocus(), { focusedNodeId: "11", viewport: { columns: 20, rows: 4 } }),
    );
    expect(result.focusOrder).toEqual([11n]);
    expect(result.focusScopes).toMatchObject([{ id: "root", nodeIds: [11n] }]);
    expect(result.accessibility.focusedNodeId).toBe("11");
    expect(result.accessibility.nodes.find((node) => node.id === "11")?.bounds).toEqual({
      column: 0,
      coordinateSpace: "surface-cells",
      height: 4,
      row: 0,
      width: 8,
    });
    expect(result.hitRegions.find((region) => region.targetId === 11n)?.clipRect).toEqual({
      column: 0,
      height: 4,
      row: 0,
      width: 8,
    });
  });

  it("keeps view labels semantic-only instead of painting them with children", () => {
    const result = requireResult(renderScene(scene, { viewport: { columns: 20, rows: 4 } }));
    expect(result.frame.spans.some((span) => span.text.includes("Side"))).toBe(false);
    expect(result.accessibility.nodes.find((node) => node.id === "11")?.name).toBe("Sidebar");
  });

  it("keeps Unicode continuations and owner spans intact after layout offsets", () => {
    const result = requireResult(renderScene(scene, { viewport: { columns: 20, rows: 4 } }));
    const wideSpan = result.frame.spans.find((span) => span.text === "界");
    expect(wideSpan).toMatchObject({ row: 0, startColumn: 16, width: 2 });
    expect(result.frame.cells).toContainEqual({
      headOffset: 1,
      kind: "continuation",
      spanId: wideSpan?.id,
    });
  });

  it("is deterministic for replayed admitted scenes", () => {
    const first = requireResult(renderScene(scene, { viewport: { columns: 80, rows: 4 } }));
    const second = requireResult(
      renderScene(structuredClone(scene), { viewport: { columns: 80, rows: 4 } }),
    );
    expect(second.frame).toEqual(first.frame);
    expect(second.layout).toEqual(first.layout);
  });

  it("paints a modal surface above content at the same legal cell coordinates", () => {
    const result = requireResult(
      renderScene(withModalSurface(), { viewport: { columns: 20, rows: 4 } }),
    );
    expect(result.frame.spans.find((span) => span.text === "M")?.semanticOwner).not.toBe("0");
    expect(result.hitRegions.find((region) => region.targetId === 20n)?.layer).toBe("modal");
    expect(
      result.layout.placements.find((placement) => placement.id === "20")?.clippedRect,
    ).toEqual({
      height: 4,
      width: 20,
      x: 0,
      y: 0,
    });
  });

  it("anchors nested overlays outside ordinary tracks and emits a valid modal frame", () => {
    const result = requireResult(
      renderScene(withNestedModal(), { viewport: { columns: 20, rows: 4 } }),
    );
    expect(result.frame.cells).toHaveLength(80);
    expect(result.layout.placements.find((placement) => placement.id === "11")?.rect).toEqual({
      height: 4,
      width: 8,
      x: 0,
      y: 0,
    });
    expect(result.layout.placements.find((placement) => placement.id === "12")?.rect.x).toBe(8);
    const modalPlacement = result.layout.placements.find((placement) => placement.id === "30");
    expect(modalPlacement?.isOverlay).toBe(true);
    expect(modalPlacement?.rect).toEqual({ height: 2, width: 12, x: 0, y: 0 });
    expect(modalPlacement?.zIndex).toBeGreaterThan(0);
    expect(result.frame.spans.some((span) => span.text === "M")).toBe(true);
    const contentSpans = result.frame.spans.filter((span) => span.text === "c");
    expect(contentSpans.every((span) => span.startColumn >= 12)).toBe(true);
  });

  it("returns a contract failure for a scene that is not admitted", () => {
    const invalidScene = structuredClone(scene);
    Object.defineProperty(invalidScene, "spec", {
      enumerable: true,
      value: { contractId: "sytui.core", revision: "0.3" },
    });
    const result = renderScene(invalidScene, { viewport: { columns: 20, rows: 4 } });
    expect(result).toMatchObject({ ok: false, error: { code: "SYTUI_SCHEMA_VALIDATION_FAILED" } });
  });
});
