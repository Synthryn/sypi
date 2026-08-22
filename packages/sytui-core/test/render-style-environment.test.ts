import { describe, expect, it } from "vitest";
import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";

import { renderScene, type SceneRenderResult } from "../src/index.ts";

const scene: SceneSnapshot = {
  baseRevision: null,
  nodes: [
    {
      bindings: [],
      children: ["11"],
      id: "10",
      kind: "View",
      portalTarget: null,
      props: { kind: "view", label: null },
      semantics: null,
      style: {
        interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
        layout: {
          direction: "column",
          gap: 0,
          height: { kind: "fraction", weight: 1 },
          overflow: "clip",
          padding: 0,
          width: { kind: "fraction", weight: 1 },
        },
        paint: { background: "default", emphasis: [], foreground: "default" },
      },
    },
    {
      bindings: [],
      children: [],
      id: "11",
      kind: "Text",
      portalTarget: null,
      props: { kind: "text", selectable: false, text: "styled" },
      semantics: null,
      style: {
        interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
        layout: {
          direction: "column",
          gap: 0,
          height: { kind: "auto" },
          overflow: "visible",
          padding: 0,
          width: { kind: "auto" },
        },
        paint: { background: "surface", emphasis: ["bold"], foreground: "cyan" },
      },
    },
  ],
  revision: "1",
  roots: [{ nodeId: "10", surfaceId: "1" }],
  sessionGeneration: "1",
  spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
  surfaces: [{ columns: 20, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 4 }],
};

function requireResult(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("scene style environment", () => {
  it("resolves ASCII and NO_COLOR before composing frame styles", () => {
    const rendered = requireResult(
      renderScene(scene, {
        styleEnvironment: { ascii: true, noColor: true },
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(rendered.styleEnvironment).toEqual({
      ascii: true,
      colorDepth: "monochrome",
      colorScheme: "dark",
      mouse: false,
      noColor: true,
      reducedMotion: false,
    });
    expect(rendered.frame.styles).toContainEqual({
      attributes: ["bold"],
      background: "default",
      foreground: "default",
      id: "1",
    });
    expect(rendered.frame.themeProfileHash).not.toBe(
      requireResult(renderScene(scene, { viewport: { columns: 20, rows: 4 } })).frame
        .themeProfileHash,
    );
  });

  it("keeps authored paint unchanged without a monochrome environment", () => {
    const rendered = requireResult(
      renderScene(scene, {
        styleEnvironment: { colorScheme: "light" },
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(rendered.styleEnvironment).toMatchObject({
      colorDepth: "truecolor",
      colorScheme: "light",
      noColor: false,
    });
    expect(rendered.frame.styles).toContainEqual({
      attributes: ["bold"],
      background: "surface",
      foreground: "cyan",
      id: "1",
    });
  });
});
