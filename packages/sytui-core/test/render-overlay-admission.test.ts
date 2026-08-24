import { describe, expect, it } from "vitest";

import {
  SYTUI_CORE_REVISION,
  type SceneNode,
  type SceneSnapshot,
  type SemanticInput,
} from "@sytui/spec";
import { HitTester, renderScene, type SceneRenderResult } from "../src/index.ts";

const basePaint = { background: "default", emphasis: [] as const, foreground: "default" };
const baseInteraction = { disabled: false, focusable: false, pointerEvents: "auto" as const };

function requireResult(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function semantics(
  role: SemanticInput["role"],
  name: string,
  relationships: readonly string[] = [],
): SemanticInput {
  return {
    description: null,
    live: "off",
    name,
    relationships,
    role,
    sensitive: false,
    state: { checked: null, disabled: false, expanded: null, selected: false },
    value: null,
  };
}

function style(options: {
  readonly height: number | "auto";
  readonly width: number | "full";
  readonly direction?: "column" | "row";
  readonly focusable?: boolean;
}): SceneNode["style"] {
  return {
    interaction: { ...baseInteraction, focusable: options.focusable ?? false },
    layout: {
      direction: options.direction ?? "column",
      gap: 0,
      height:
        options.height === "auto"
          ? { kind: "auto" as const }
          : { kind: "cells" as const, value: options.height },
      overflow: "clip",
      padding: 0,
      width:
        options.width === "full"
          ? { kind: "fraction" as const, weight: 1 }
          : { kind: "cells" as const, value: options.width },
    },
    paint: basePaint,
  };
}

function viewNode(
  id: string,
  children: readonly string[],
  nodeStyle: SceneNode["style"],
  nodeSemantics: SemanticInput | null = null,
): SceneNode {
  return {
    bindings: [],
    children,
    id,
    kind: "View",
    portalTarget: null,
    props: { kind: "view", label: nodeSemantics?.name ?? null },
    semantics: nodeSemantics,
    style: nodeStyle,
  };
}

function textNode(id: string, text: string): SceneNode {
  return {
    bindings: [],
    children: [],
    id,
    kind: "Text",
    portalTarget: null,
    props: { kind: "text", selectable: false, text },
    semantics: null,
    style: style({ height: "auto", width: "full" }),
  };
}

function overlayNode(options: {
  readonly id: string;
  readonly children: readonly string[];
  readonly layer: "modal" | "popover";
  readonly width: number | "full";
  readonly height: number;
  readonly nodeSemantics: SemanticInput | null;
  readonly anchorId?: string;
  readonly focusable?: boolean;
}): SceneNode {
  return {
    bindings: [],
    children: options.children,
    id: options.id,
    kind: "Overlay",
    portalTarget: null,
    props: { kind: "overlay", layer: options.layer },
    semantics: options.nodeSemantics,
    style: style({
      focusable: options.focusable,
      height: options.height,
      width: options.width,
    }),
    ...(options.anchorId === undefined ? {} : { anchorId: options.anchorId }),
  };
}

function scene(nodes: readonly SceneNode[], columns: number, rows = 8): SceneSnapshot {
  return {
    baseRevision: null,
    nodes,
    revision: "1",
    roots: [{ nodeId: "1", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [
      {
        columns,
        id: "1",
        kind: "fullscreen",
        ownership: "entire-viewport",
        rows,
      },
    ],
  };
}

function anchoredPanelScene(
  columns: number,
  panelAnchorId = "10",
  anchorHeight = 1,
  panelRelationships: readonly string[] = [],
): SceneSnapshot {
  const root = viewNode("1", ["10", "12", "20"], style({ height: 8, width: "full" }));
  const anchor = viewNode(
    "10",
    [],
    style({ height: anchorHeight, width: 4, focusable: true }),
    semantics("button", "anchor"),
  );
  const description = viewNode(
    "12",
    [],
    style({ height: 1, width: 8 }),
    semantics("status", "description"),
  );
  const outer = overlayNode({
    children: ["21"],
    height: 8,
    id: "20",
    layer: "popover",
    nodeSemantics: semantics("menu", "menu", ["12"]),
    width: "full",
  });
  const panel = overlayNode({
    anchorId: panelAnchorId,
    children: ["22"],
    focusable: true,
    height: 2,
    id: "21",
    layer: "popover",
    nodeSemantics: semantics("region", "panel", panelRelationships),
    width: 8,
  });
  const menu = textNode("22", "MENU");
  return scene([root, anchor, description, outer, panel, menu], columns);
}

describe("render overlay anchor admission", () => {
  it("does not position a modal dialog from its invoker relationship", () => {
    const root = viewNode("1", ["10", "20"], style({ height: 8, width: "full" }));
    const anchor = viewNode(
      "10",
      [],
      style({ height: 1, width: 4 }),
      semantics("button", "anchor"),
    );
    const dialog = overlayNode({
      children: ["21"],
      height: 2,
      id: "20",
      layer: "modal",
      nodeSemantics: semantics("dialog", "confirm", ["10"]),
      width: 8,
      focusable: true,
    });
    const body = textNode("21", "CONFIRM");
    const result = requireResult(
      renderScene(scene([root, anchor, dialog, body], 20), {
        focusedNodeId: "20",
        viewport: { columns: 20, rows: 8 },
      }),
    );
    expect(result.layout.placements.find((placement) => placement.id === "20")?.rect).toEqual({
      height: 2,
      width: 8,
      x: 0,
      y: 0,
    });
    expect(result.focusOrder).toContain(20n);
  });

  it.each([20, 40, 80, 120])(
    "anchors the admitted child surface while preserving outer relationships at %d columns",
    (columns) => {
      const result = requireResult(
        renderScene(anchoredPanelScene(columns), {
          focusedNodeId: "21",
          viewport: { columns, rows: 8 },
        }),
      );
      const outer = result.layout.placements.find((placement) => placement.id === "20");
      const panel = result.layout.placements.find((placement) => placement.id === "21");
      expect(outer?.rect).toEqual({ height: 8, width: columns, x: 0, y: 0 });
      expect(panel?.rect).toEqual({ height: 2, width: 8, x: 0, y: 2 });
      expect(result.frame.cells).toHaveLength(columns * 8);
      expect(result.frame.spans.map((span) => span.text).join("")).toContain("MENU");
      expect(result.focusOrder).toContain(21n);
      expect(result.hitRegions.some((region) => region.targetId === 21n)).toBe(true);
      const hitTester = new HitTester();
      expect(hitTester.replace(result.hitRegions)).toMatchObject({ ok: true });
      expect(hitTester.hitTest(0, 2)).toMatchObject({ ok: true, value: { targetId: 22n } });
    },
  );

  it("fails closed for a stale admitted child anchor without hiding the semantic parent", () => {
    const result = requireResult(
      renderScene(anchoredPanelScene(20, "10", 0), {
        focusedNodeId: "21",
        viewport: { columns: 20, rows: 8 },
      }),
    );
    expect(result.layout.placements.find((placement) => placement.id === "20")).toMatchObject({
      visible: true,
      rect: { x: 0, y: 0, width: 20, height: 8 },
    });
    expect(result.layout.placements.find((placement) => placement.id === "21")).toMatchObject({
      clippedRect: null,
      visible: false,
    });
    expect(result.focusOrder).not.toContain(21n);
    expect(result.frame.spans.map((span) => span.text).join("")).not.toContain("MENU");
  });

  it("uses explicit placement metadata instead of the first arbitrary relationship", () => {
    const result = requireResult(
      renderScene(anchoredPanelScene(20, "10", 1, ["12"]), {
        focusedNodeId: "21",
        viewport: { columns: 20, rows: 8 },
      }),
    );
    expect(result.layout.placements.find((placement) => placement.id === "21")?.rect).toEqual({
      height: 2,
      width: 8,
      x: 0,
      y: 2,
    });
  });
});
