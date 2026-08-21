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
