import { describe, expect, it } from "vitest";
import { SYTUI_CORE_REVISION, type PaintStyle, type SceneSnapshot } from "@sytui/spec";

import {
  DEFAULT_THEME,
  DEFAULT_THEME_PROFILE_HASH,
  LIGHT_THEME,
  renderScene,
  resolveTheme,
  type SceneRenderResult,
  type StyleTheme,
} from "../src/index.ts";
import {
  createStyleColorLoweringCache,
  resolveThemeColor,
  resolveThemePaint,
  resolvedThemeProfileHash,
} from "../src/style-theme.ts";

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

function sceneWithPaint(sceneValue: SceneSnapshot, paint: PaintStyle): SceneSnapshot {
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
    const supportedColor = /^(?:default|black|red|green|yellow|blue|magenta|cyan|white)$/u;
    const dark = requireTheme(resolveTheme(DEFAULT_THEME, { colorScheme: "dark" }));
    const light = requireTheme(resolveTheme(DEFAULT_THEME, { colorScheme: "light" }));

    for (const activeTheme of [dark, light]) {
      for (const token of Object.keys(DEFAULT_THEME.tokens)) {
        expect(resolveThemeColor(token, activeTheme)).toMatch(supportedColor);
      }
      for (const value of Object.values(activeTheme.tokens)) {
        expect(resolveThemeColor(value, activeTheme)).toMatch(supportedColor);
      }
      expect(resolveThemeColor("WHITE", activeTheme)).toBe("white");
    }
  });

  it("emits terminal literals for the default theme before CellFrame composition", () => {
    const defaultScene = sceneWithPaint(scene, {
      ...scene.nodes[1].style.paint,
      background: "surface",
      foreground: "text",
    });
    const rendered = requireRender(
      renderScene(defaultScene, {
        theme: DEFAULT_THEME,
        styleEnvironment: { colorScheme: "dark" },
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const supportedColor = /^(?:default|black|red|green|yellow|blue|magenta|cyan|white)$/u;

    expect(rendered.frame.styles).toContainEqual({
      attributes: [],
      background: "black",
      foreground: "white",
      id: "1",
    });
    const colors = rendered.frame.styles.flatMap((style) => [style.foreground, style.background]);
    expect(colors.filter((color) => supportedColor.test(color))).toEqual(colors);
    expect(rendered.frame.themeProfileHash).toBe(DEFAULT_THEME_PROFILE_HASH);
  });

  it("keeps light semantic paints readable in a direct scene frame", () => {
    const lightScene = sceneWithPaint(scene, {
      ...scene.nodes[1].style.paint,
      background: "surface",
      foreground: "text",
    });
    const rendered = requireRender(
      renderScene(lightScene, {
        styleEnvironment: { colorScheme: "light" },
        theme: LIGHT_THEME,
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(rendered.theme.mode).toBe("light");
    expect(resolveThemeColor("text", rendered.theme)).toBe("black");
    expect(resolveThemeColor("surface", rendered.theme)).toBe("white");
    expect(resolveThemeColor("raised", rendered.theme)).toBe("cyan");
    expect(rendered.frame.styles).toContainEqual({
      attributes: [],
      background: "white",
      foreground: "black",
      id: "1",
    });
  });

  it("resolves custom token references through the active theme branch", () => {
    const custom = {
      ...DEFAULT_THEME,
      id: "branch-alias-test-theme",
      tokens: { ...DEFAULT_THEME.tokens, brand: "accent" },
      branches: {
        dark: { tokens: { accent: "red" } },
        light: { tokens: { accent: "blue" } },
      },
    } satisfies StyleTheme;
    const light = requireTheme(resolveTheme(custom, { colorScheme: "light" }));

    expect(resolveThemeColor("brand", light)).toBe("blue");
  });

  it("inherits a custom theme color depth only when the environment omits it", () => {
    const ansi16Theme: StyleTheme = {
      ...LIGHT_THEME,
      colorDepth: "ansi16",
      id: "light-ansi16-test-theme",
    };
    const lightScene = sceneWithPaint(scene, {
      ...scene.nodes[1].style.paint,
      background: "surface",
      foreground: "text",
    });
    const inherited = requireRender(
      renderScene(lightScene, {
        styleEnvironment: { colorScheme: "light" },
        theme: ansi16Theme,
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const explicit = requireRender(
      renderScene(lightScene, {
        styleEnvironment: { colorDepth: "truecolor", colorScheme: "light" },
        theme: ansi16Theme,
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(inherited.theme.colorDepth).toBe("ansi16");
    expect(inherited.styleEnvironment.colorDepth).toBe("ansi16");
    expect(explicit.theme.colorDepth).toBe("truecolor");
    expect(explicit.styleEnvironment.colorDepth).toBe("truecolor");
  });

  it("validates typed theme colors and lowers them to route capabilities", () => {
    const custom = requireTheme(
      resolveTheme({
        ...DEFAULT_THEME,
        id: "typed-color-test-theme",
        tokens: { ...DEFAULT_THEME.tokens, hex: "#ff0000" },
        branches: { dark: { tokens: { branch: "truecolor:00ff00" } } },
      }),
    );

    expect(resolveThemeColor("hex", custom)).toBe("truecolor:ff0000");
    expect(resolveThemeColor("hex", custom, "ansi256")).toBe("ansi256:196");
    expect(resolveThemeColor("hex", custom, "ansi16")).toBe("bright-red");
    expect(resolveThemeColor("branch", custom, "ansi16")).toBe("bright-green");

    const ansi16Theme = requireTheme(
      resolveTheme({
        ...DEFAULT_THEME,
        id: "typed-color-ansi16-test-theme",
        colorDepth: "ansi16",
        tokens: { ...DEFAULT_THEME.tokens, hex: "#ff0000" },
      }),
    );
    expect(resolveThemeColor("hex", ansi16Theme)).toBe("bright-red");

    const invalid = requireTheme(
      resolveTheme({
        ...DEFAULT_THEME,
        id: "invalid-color-test-theme",
        tokens: { ...DEFAULT_THEME.tokens, invalid: "brand-blue" },
      }),
    );
    expect(() => resolveThemeColor("invalid", invalid)).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(
      resolveTheme({
        ...DEFAULT_THEME,
        id: "hex-color-test-theme",
        tokens: { ...DEFAULT_THEME.tokens, invalid: "truecolor:12345" },
      }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" } });
  });

  it("keeps large custom ANSI256 scenes within the lowering budget", () => {
    const custom: StyleTheme = {
      ...DEFAULT_THEME,
      colorDepth: "ansi256",
      id: "large-ansi256-cache-test-theme",
      tokens: {
        ...DEFAULT_THEME.tokens,
        customBackground: "truecolor:ab3412",
        customForeground: "truecolor:12ab34",
      },
    };
    const resolved = requireTheme(resolveTheme(custom));
    const environment = {
      ascii: false,
      colorDepth: "ansi256" as const,
      colorScheme: "dark" as const,
      mouse: false,
      noColor: false,
      reducedMotion: false,
    };
    const paint = {
      background: "customBackground",
      emphasis: [],
      foreground: "customForeground",
    };
    const colors = createStyleColorLoweringCache();
    for (let index = 0; index < 512; index += 1) {
      resolveThemePaint(paint, environment, resolved, colors);
    }
    expect(colors.values).toHaveLength(2);

    const textNodes = Array.from({ length: 512 }, (_, index) => ({
      ...scene.nodes[1],
      id: String(index + 2),
      props: { ...scene.nodes[1].props, text: "paint" },
      style: { ...scene.nodes[1].style, paint },
    }));
    const largeScene = {
      ...scene,
      nodes: [{ ...scene.nodes[0], children: textNodes.map((node) => node.id) }, ...textNodes],
    } satisfies SceneSnapshot;
    const rendered = requireRender(
      renderScene(largeScene, {
        styleEnvironment: { colorDepth: "ansi256" },
        theme: custom,
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(rendered.frame.styles).toContainEqual({
      attributes: [],
      background: resolveThemeColor("customBackground", resolved, "ansi256"),
      foreground: resolveThemeColor("customForeground", resolved, "ansi256"),
      id: "1",
    });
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
