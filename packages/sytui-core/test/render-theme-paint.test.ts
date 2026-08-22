import { describe, expect, it } from "vitest";
import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";

import {
  DEFAULT_THEME,
  renderScene,
  resolveTheme,
  type SceneRenderResult,
  type StyleTheme,
} from "../src/index.ts";
import { resolveThemeColor, resolvedThemeProfileHash } from "../src/style-theme.ts";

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
        ...baseStyle,
        layout: {
          ...baseStyle.layout,
          height: { kind: "fraction", weight: 1 },
          width: { kind: "fraction", weight: 1 },
        },
        paint: { background: "default", emphasis: [], foreground: "default" },
      },
    },
    {
      bindings: [],
      children: [],
      id: "2",
      kind: "Text",
      portalTarget: null,
      props: { kind: "text", selectable: false, text: "paint" },
      semantics: null,
      style: {
        ...baseStyle,
        paint: { background: "panel", emphasis: [], foreground: "content" },
      },
    },
  ],
  revision: "1",
  roots: [{ nodeId: "1", surfaceId: "1" }],
  sessionGeneration: "1",
  spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
  surfaces: [{ columns: 20, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 4 }],
};

const theme: StyleTheme = {
  ...DEFAULT_THEME,
  id: "paint-test-theme",
  tokens: {
    ...DEFAULT_THEME.tokens,
    content: "green",
    panel: "blue",
  },
  tokenAliases: {
    contentAlias: "content",
    panelAlias: "panel",
  },
};

function requireTheme(result: ReturnType<typeof resolveTheme>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireRender(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function sceneWithPaint(sceneValue: SceneSnapshot, paint: Readonly<Record<string, string>>) {
  return {
    ...sceneValue,
    nodes: sceneValue.nodes.map((node) =>
      node.id === "2" ? { ...node, style: { ...node.style, paint } } : node,
    ),
  } satisfies SceneSnapshot;
}

describe("active theme paint resolution", () => {
  it("resolves foreground and background tokens before CellFrame styles", () => {
    const baselineScene = sceneWithPaint(scene, {
      ...scene.nodes[1].style.paint,
      background: "surface",
      foreground: "cyan",
    });
    const themed = requireRender(renderScene(scene, { theme, viewport: { columns: 20, rows: 4 } }));
    const defaultTheme = requireRender(
      renderScene(baselineScene, { viewport: { columns: 20, rows: 4 } }),
    );

    expect(themed.frame.styles).toContainEqual({
      attributes: [],
      background: "blue",
      foreground: "green",
      id: "1",
    });
    expect(themed.frame.themeProfileHash).not.toBe(defaultTheme.frame.themeProfileHash);
    expect(themed.frame.themeProfileHash).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("resolves aliases and rejects an undeclared non-literal token", () => {
    const resolved = requireTheme(resolveTheme(theme));
    expect(resolveThemeColor("contentAlias", resolved)).toBe("green");
    expect(resolveThemeColor("panelAlias", resolved)).toBe("blue");
    expect(() => resolveThemeColor("not-declared", resolved)).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );

    const invalidScene = sceneWithPaint(scene, {
      ...scene.nodes[1].style.paint,
      foreground: "not-declared",
    });
    expect(renderScene(invalidScene, { theme, viewport: { columns: 20, rows: 4 } })).toMatchObject({
      ok: false,
    });
  });

  it("lowers default semantic tokens and branches to terminal colors", () => {
    const supportedColor =
      /^(?:default|black|red|green|yellow|blue|magenta|cyan|white|#[0-9a-f]{6})$/iu;
    const dark = requireTheme(resolveTheme(DEFAULT_THEME, { colorScheme: "dark" }));
    const light = requireTheme(resolveTheme(DEFAULT_THEME, { colorScheme: "light" }));

    for (const activeTheme of [dark, light]) {
      for (const token of Object.keys(DEFAULT_THEME.tokens)) {
        expect(resolveThemeColor(token, activeTheme)).toMatch(supportedColor);
      }
      for (const value of Object.values(activeTheme.tokens)) {
        expect(resolveThemeColor(value, activeTheme)).toMatch(supportedColor);
      }
    }
  });

  it("rejects custom token values that are not terminal colors", () => {
    const custom = requireTheme(
      resolveTheme({
        ...DEFAULT_THEME,
        id: "invalid-color-test-theme",
        tokens: { ...DEFAULT_THEME.tokens, invalid: "brand-blue" },
      }),
    );

    expect(() => resolveThemeColor("invalid", custom)).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(
      resolveThemeColor(
        "validHex",
        requireTheme(
          resolveTheme({
            ...DEFAULT_THEME,
            id: "valid-color-test-theme",
            tokens: { ...DEFAULT_THEME.tokens, validHex: "#123456" },
          }),
        ),
      ),
    ).toBe("#123456");
  });

  it("hashes canonical resolved themes independent of object insertion order", () => {
    const resolved = requireTheme(resolveTheme(theme));
    const reordered = requireTheme(
      resolveTheme({
        ...theme,
        tokens: Object.fromEntries(Object.entries(theme.tokens).toReversed()),
      }),
    );
    const environment = {
      ascii: false,
      colorDepth: "truecolor" as const,
      colorScheme: "dark" as const,
      mouse: false,
      noColor: false,
      reducedMotion: false,
    };
    expect(resolvedThemeProfileHash(resolved, environment)).toBe(
      resolvedThemeProfileHash(reordered, environment),
    );
  });
});
