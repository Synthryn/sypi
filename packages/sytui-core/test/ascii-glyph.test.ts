import { describe, expect, it } from "vitest";
import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";

import {
  DEFAULT_THEME,
  renderScene,
  type SceneRenderResult,
  type StyleTheme,
} from "../src/index.ts";

const baseStyle = {
  interaction: { disabled: false, focusable: false, pointerEvents: "auto" as const },
  layout: {
    direction: "column" as const,
    gap: 0,
    height: { kind: "auto" as const },
    overflow: "visible" as const,
    padding: 0,
    width: { kind: "auto" as const },
  },
  paint: { background: "default", emphasis: [], foreground: "default" },
};

function scene(text: string, glyph?: string): SceneSnapshot {
  return {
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
          ...baseStyle,
          layout: {
            ...baseStyle.layout,
            height: { kind: "fraction", weight: 1 },
            width: { kind: "fraction", weight: 1 },
          },
        },
      },
      {
        bindings: [],
        children: [],
        id: "11",
        kind: "Text",
        portalTarget: null,
        props: {
          kind: "text",
          selectable: false,
          text,
          ...(glyph === undefined ? {} : { glyph }),
        },
        semantics: null,
        style: baseStyle,
      },
    ],
    revision: "1",
    roots: [{ nodeId: "10", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [{ columns: 20, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 2 }],
  };
}

function requireFrame(text: string, ascii: boolean, glyph?: string, theme?: StyleTheme) {
  const result = renderScene(scene(text, glyph), {
    styleEnvironment: { ascii },
    ...(theme === undefined ? {} : { theme }),
    viewport: { columns: 20, rows: 2 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.frame;
}

function requireSceneNode(
  sceneValue: SceneSnapshot,
  index: number,
): SceneSnapshot["nodes"][number] {
  const node = sceneValue.nodes[index];
  if (node === undefined) throw new Error(`glyph scene node ${index} is missing`);
  return node;
}

function requireRenderResult(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("ASCII theme glyph lowering", () => {
  it("lowers a semantic border run before CellFrame composition", () => {
    const unicode = requireFrame("────", false, "horizontal");
    const ascii = requireFrame("────", true, "horizontal");

    expect(unicode.spans.map((span) => span.text).join("")).toBe("────");
    expect(ascii.spans.map((span) => span.text).join("")).toBe("----");
    expect(ascii.cells.slice(0, 4).map((cell) => cell.kind)).toEqual([
      "head",
      "head",
      "head",
      "head",
    ]);
  });

  it("resolves UI glyph aliases through the default render theme", () => {
    const border = requireFrame("────", true, "border");
    const selection = requireFrame("▸", true, "selection");

    expect(border.spans.map((span) => span.text).join("")).toBe("----");
    expect(selection.spans.map((span) => span.text).join("")).toBe(">");
  });

  it("keeps UI glyph aliases unchanged in the Unicode profile", () => {
    const border = requireFrame("────", false, "border");
    const selection = requireFrame("▸", false, "selection");

    expect(border.spans.map((span) => span.text).join("")).toBe("────");
    expect(selection.spans.map((span) => span.text).join("")).toBe("▸");
  });

  it("does not infer authored Unicode as a semantic glyph", () => {
    const frame = requireFrame("────", true);

    expect(frame.spans.map((span) => span.text).join("")).toBe("────");
  });

  it("preserves authored Unicode beside an explicitly marked glyph", () => {
    const frame = requireFrame("界─", true, "horizontal");

    expect(frame.spans.map((span) => span.text).join("")).toBe("界-");
  });

  it("resolves semantic glyphs from a validated custom registry", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      glyphs: {
        ...DEFAULT_THEME.glyphs,
        horizontal: { ascii: "=", unicode: "╸" },
      },
      id: "custom-border-theme",
    };
    const unicode = requireFrame("╸╸", false, "horizontal", theme);
    const ascii = requireFrame("╸╸", true, "horizontal", theme);

    expect(unicode.spans.map((span) => span.text).join("")).toBe("╸╸");
    expect(ascii.spans.map((span) => span.text).join("")).toBe("==");
  });

  it("rewrites the default semantic source through a custom registry", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      glyphs: {
        ...DEFAULT_THEME.glyphs,
        selection: { ascii: "=", unicode: "◆" },
      },
      id: "custom-selection-theme",
    };
    const unicode = requireFrame("▸", false, "selection", theme);
    const ascii = requireFrame("▸", true, "selection", theme);

    expect(unicode.spans.map((span) => span.text).join("")).toBe("◆");
    expect(ascii.spans.map((span) => span.text).join("")).toBe("=");

    const authored = requireFrame("▸", true, undefined, theme);
    expect(authored.spans.map((span) => span.text).join("")).toBe("▸");
  });

  it("measures custom glyph cell width before laying out an auto-sized row", () => {
    const customTheme: StyleTheme = {
      ...DEFAULT_THEME,
      glyphs: {
        ...DEFAULT_THEME.glyphs,
        selection: { ascii: ">", unicode: "界" },
      },
      id: "wide-selection-theme",
    };
    const candidate = scene("▸", "selection");
    const root = requireSceneNode(candidate, 0);
    const rowScene: SceneSnapshot = {
      ...candidate,
      nodes: [
        {
          ...root,
          style: {
            ...root.style,
            layout: { ...root.style.layout, direction: "row" },
          },
        },
        ...candidate.nodes.slice(1),
      ],
      surfaces: [{ ...candidate.surfaces[0], columns: 2, rows: 1 }],
    };

    const rendered = requireRenderResult(
      renderScene(rowScene, {
        theme: customTheme,
        viewport: { columns: 2, rows: 1 },
      }),
    );

    expect(rendered.layout.placements.find((placement) => placement.id === "11")?.rect).toEqual({
      height: 1,
      width: 2,
      x: 0,
      y: 0,
    });
    expect(rendered.frame.spans.map((span) => span.text).join("")).toBe("界");
    expect(rendered.frame.cells).toHaveLength(2);
  });

  it("rejects an unknown semantic glyph instead of rewriting authored text", () => {
    const result = renderScene(scene("────", "missing"), {
      styleEnvironment: { ascii: true },
      viewport: { columns: 20, rows: 2 },
    });

    expect(result).toMatchObject({
      error: { code: "SYTUI_SCHEMA_VALIDATION_FAILED" },
      ok: false,
    });
  });
});
