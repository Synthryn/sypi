import { describe, expect, it } from "vitest";
import type { CellFrame } from "@sytui/spec";

import {
  composeCellFrame,
  compileStyle,
  DARK_THEME,
  DEFAULT_THEME,
  LIGHT_THEME,
  resolveTheme,
  StyleCompiler,
  toCellFrameStyleInput,
  toDeclaredStyle,
  type AuthorStyle,
  type StyleCompilation,
  type StyleTheme,
  type StyleUtility,
} from "../src/index.ts";

function requireCompilation(result: ReturnType<typeof compileStyle>): StyleCompilation {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireTheme(result: ReturnType<typeof resolveTheme>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireFrame(result: ReturnType<typeof composeCellFrame>): CellFrame {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("SyTUI StyleIR and utility compiler", () => {
  it("exposes a typed utility vocabulary while retaining bounded runtime checks", () => {
    const utilities: readonly StyleUtility<"accent" | "surface" | "brand", "card">[] = [
      "col",
      "gap-1",
      "h-3",
      "min-h-2",
      "overflow-scroll",
      "focus:selected:bg-accent",
      "@compact:p-1",
      "focus:ansi256:card",
    ];

    const compilation = requireCompilation(
      compileStyle({
        theme: {
          ...DEFAULT_THEME,
          id: "typed-composed-utility-test",
          tokenAliases: { brand: "accent" },
          utilityAliases: { card: "bg-brand" },
        },
        utilities,
        state: { focus: true, selected: true },
        capabilities: { colorDepth: "ansi256" },
        conditions: ["compact"],
      }),
    );

    expect(compilation.ir.layout).toMatchObject({
      direction: "column",
      height: { kind: "cells", value: 3 },
      minHeight: 2,
      overflow: "scroll",
      padding: 1,
    });
    expect(compilation.ir.paint.background).toBe("dark-accent");
  });

  it("lowers typed styles and utilities to identical IR", () => {
    const typed: AuthorStyle = {
      layout: {
        direction: "row",
        width: { kind: "cells", value: 20 },
        gap: 2,
        padding: 1,
      },
      paint: { foreground: "text", background: "surface", emphasis: ["bold"] },
    };
    const typedCompilation = requireCompilation(compileStyle({ style: typed }));
    const utilityCompilation = requireCompilation(
      compileStyle({ utilities: "row w-20 gap-2 p-1 fg-text bg-surface bold" }),
    );

    expect(utilityCompilation.ir).toEqual(typedCompilation.ir);
    expect(utilityCompilation.style).toEqual(typedCompilation.style);
  });

  it("accepts the Tailwind-compatible text colour alias", () => {
    const foreground = requireCompilation(compileStyle({ utilities: "text-text" }));
    const legacy = requireCompilation(compileStyle({ utilities: "fg-text" }));

    expect(foreground.ir.paint.foreground).toBe(legacy.ir.paint.foreground);
    expect(foreground.style).toEqual(legacy.style);
  });

  it("applies bounded hover enter and leave variants without changing idle output", () => {
    const compiler = new StyleCompiler();
    const idle = requireCompilation(
      compiler.compile({ utilities: "bg-surface hover:bg-accent", state: { hover: false } }),
    );
    const idleAgain = requireCompilation(
      compiler.compile({ utilities: "bg-surface hover:bg-accent", state: { hover: false } }),
    );
    const entered = requireCompilation(
      compiler.compile({ utilities: "bg-surface hover:bg-accent", state: { hover: true } }),
    );
    const left = requireCompilation(
      compiler.compile({ utilities: "bg-surface hover:bg-accent", state: { hover: false } }),
    );

    expect(idle.ir.paint.background).toBe("surface");
    expect(idleAgain).toBe(idle);
    expect(entered.ir.paint.background).toBe("dark-accent");
    expect(left).toBe(idle);
  });

  it("lowers typed theme colors to each declared capability", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "typed-color-style-test",
      tokens: { ...DEFAULT_THEME.tokens, vivid: "truecolor:ff0000" },
    };
    const truecolor = requireCompilation(
      compileStyle({ theme, style: { paint: { foreground: "vivid" } } }),
    );
    const ansi256 = requireCompilation(
      compileStyle({
        theme,
        style: { paint: { foreground: "vivid" } },
        environment: { colorDepth: "ansi256" },
      }),
    );
    const ansi16 = requireCompilation(
      compileStyle({
        theme,
        style: { paint: { foreground: "vivid" } },
        environment: { colorDepth: "ansi16" },
      }),
    );
    const monochrome = requireCompilation(
      compileStyle({
        theme,
        style: { paint: { foreground: "vivid" } },
        environment: { noColor: true },
      }),
    );

    expect(truecolor.ir.paint.foreground).toBe("truecolor:ff0000");
    expect(ansi256.ir.paint.foreground).toBe("ansi256:196");
    expect(ansi16.ir.paint.foreground).toBe("bright-red");
    expect(monochrome.ir.paint.foreground).toBe("default");
  });

  it("applies the documented precedence order", () => {
    const themeRecipe = {
      base: { paint: { background: "surface" } },
    };
    const componentVariant: AuthorStyle = { paint: { background: "raised" } };
    const compilation = requireCompilation(
      compileStyle({
        themeRecipe,
        componentVariant,
        utilities: "bg-accent",
        style: { paint: { background: "danger" } },
      }),
    );

    expect(compilation.style.paint.background).toBe("danger");
  });

  it("handles state, capability, and named condition variants", () => {
    const compilation = requireCompilation(
      compileStyle({
        utilities: "focus:bg-focus @compact:p-2 ansi256:bg-accent",
        state: { focus: true },
        capabilities: { colorDepth: "ansi256" },
        conditions: ["compact"],
      }),
    );

    expect(compilation.style.paint.background).toBe("dark-accent");
    expect(compilation.style.layout.padding).toBe(2);
  });

  it("resolves custom semantic aliases and direct terminal literals deterministically", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "custom-style-contract",
      tokens: {
        ...DEFAULT_THEME.tokens,
        brand: "#12abef",
        panel: "surface",
      },
      tokenAliases: { accent: "brand" },
      utilityAliases: {
        card: "col h-3 min-h-2 overflow-scroll fg-accent bg-panel",
      },
    };
    const aliased = requireCompilation(
      compileStyle({
        theme,
        utilities: "card focus:bg-accent selected:inverse disabled:dim @compact:p-2",
        state: { focus: true, selected: true, disabled: true },
        conditions: ["compact"],
      }),
    );
    const literal = requireCompilation(
      compileStyle({ theme, style: { paint: { foreground: "#ff0000" } } }),
    );

    expect(aliased.ir).toMatchObject({
      layout: {
        height: { kind: "cells", value: 3 },
        minHeight: 2,
        overflow: "scroll",
        padding: 2,
      },
      paint: {
        background: "truecolor:12abef",
        foreground: "truecolor:12abef",
        emphasis: ["inverse", "dim"],
      },
    });
    expect(literal.ir.paint.foreground).toBe("truecolor:ff0000");
  });

  it("does not reuse a cached compilation after a configured theme changes", () => {
    const tokens = { ...DEFAULT_THEME.tokens, brand: "red" };
    const compiler = new StyleCompiler({
      theme: { ...DEFAULT_THEME, id: "mutable-theme-cache", tokens },
    });

    const first = requireCompilation(compiler.compile({ utilities: "fg-brand" }));
    tokens.brand = "blue";
    const second = requireCompilation(compiler.compile({ utilities: "fg-brand" }));

    expect(first.ir.paint.foreground).toBe("red");
    expect(second.ir.paint.foreground).toBe("blue");
    expect(second).not.toBe(first);
  });

  it("expands utility aliases and resolves token aliases", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      tokens: { ...DARK_THEME.tokens, aliasColor: "accent" },
      tokenAliases: { aliasColor: "accent" },
      utilityAliases: { card: "p-2 bg-aliasColor border-border" },
    };
    const compilation = requireCompilation(compileStyle({ theme, utilities: "card" }));

    expect(compilation.utilities).toEqual(["p-2", "bg-aliasColor", "border-border"]);
    expect(compilation.ir.layout.padding).toBe(2);
    expect(compilation.ir.paint.background).toBe("dark-accent");
    expect(compilation.ir.paint.border).toBe("border");
  });

  it("preserves composed custom aliases and token aliases through fallbacks", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "composed-custom-alias-fallback-test",
      tokens: { ...DARK_THEME.tokens, brand: "truecolor:ff0000" },
      tokenAliases: { primary: "brand" },
      utilityAliases: { card: "p-2 bg-primary border-primary" },
    };
    const result = compileStyle({
      theme,
      utilities: "focus:ansi256:card ansi16:bg-surface",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });

    expect(requireCompilation(result)).toMatchObject({
      utilities: [
        "focus:ansi256:p-2",
        "focus:ansi256:bg-primary",
        "focus:ansi256:border-primary",
        "ansi16:bg-surface",
      ],
      ir: {
        layout: { padding: 0 },
        paint: { background: "surface", border: null },
      },
    });
  });

  it("lowers nested token aliases from a custom utility macro", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "nested-token-alias-test",
      tokens: { ...DARK_THEME.tokens, brand: "truecolor:ff0000" },
      tokenAliases: { primary: "brand" },
      utilityAliases: { card: "bg-primary border-primary" },
    };
    const compilation = requireCompilation(
      compileStyle({ theme, utilities: "card", environment: { colorDepth: "ansi16" } }),
    );

    expect(compilation.ir.paint).toMatchObject({
      background: "bright-red",
      border: "bright-red",
    });
  });

  it("rejects empty or oversized utility aliases before class expansion", () => {
    const empty = compileStyle({
      theme: { ...DARK_THEME, id: "empty-utility-alias-test", utilityAliases: { card: " \n\t" } },
    });
    const oversized = compileStyle({
      theme: {
        ...DARK_THEME,
        id: "oversized-utility-alias-test",
        utilityAliases: { card: Array.from({ length: 257 }, () => "p-1").join(" ") },
      },
    });

    expect(empty).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(oversized).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
  });

  it("normalizes multi-token utility groups before composed alias matching", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "composed-utility-group-test",
      tokenAliases: { primary: "accent" },
      utilityAliases: { card: "p-2 bg-primary" },
    };
    const inactive = compileStyle({
      theme,
      utilities: ["focus:ansi256:card ansi16:bg-surface", "border-border"],
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });
    const active = compileStyle({
      theme,
      utilities: ["focus:ansi256:card", "ansi16:bg-surface"],
      state: { focus: true },
      capabilities: { colorDepth: "ansi16" },
    });

    const compilation = requireCompilation(inactive);
    expect(compilation.utilities).toEqual([
      "focus:ansi256:p-2",
      "focus:ansi256:bg-primary",
      "ansi16:bg-surface",
      "border-border",
    ]);
    expect(compilation.ir.layout.padding).toBe(0);
    expect(compilation.ir.paint.background).toBe("surface");
    expect(compilation.ir.paint.border).toBe("border");
    expect(active).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
    });
  });

  it("rejects unresolved token aliases even when their composed utility is inactive", () => {
    const result = compileStyle({
      theme: {
        ...DARK_THEME,
        id: "invalid-composed-token-alias-test",
        tokenAliases: { primary: "missing" },
        utilityAliases: { card: "bg-primary" },
      },
      utilities: "focus:card",
      state: { focus: false },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
  });

  it("rejects unknown utilities, cycles, limits, and unsupported capabilities", () => {
    const unknown = compileStyle({ utilities: "not-a-utility" });
    const cycle = compileStyle({
      theme: { ...DEFAULT_THEME, utilityAliases: { first: "second", second: "first" } },
      utilities: "first",
    });
    const tooLarge = compileStyle({ utilities: "gap-999999" });
    const unavailable = compileStyle({
      utilities: "truecolor:bg-surface",
      capabilities: { colorDepth: "ansi16" },
    });
    const malformedAlias = compileStyle({
      theme: { ...DEFAULT_THEME, utilityAliases: { "bad:name": "p-1" } },
      utilities: "p-1",
    });

    expect(unknown).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" } });
    expect(cycle).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_CYCLE" } });
    expect(tooLarge).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" } });
    expect(unavailable).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
    });
    expect(malformedAlias).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
  });

  it("rejects ambiguous colon-bearing theme names at admission", () => {
    const tokenName = compileStyle({
      theme: { ...DEFAULT_THEME, id: "colon-token-name", tokens: { "brand:light": "cyan" } },
      utilities: "bg-surface",
    });
    const aliasName = compileStyle({
      theme: {
        ...DEFAULT_THEME,
        id: "colon-alias-name",
        tokenAliases: { "primary:light": "accent" },
      },
      utilities: "bg-surface",
    });

    expect(tokenName).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(aliasName).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
  });

  it("validates conditional utility bodies before an unmatched variant can skip them", () => {
    const unknownLaterToken = compileStyle({
      utilities: "row focus:not-a-utility",
      state: { focus: false },
    });
    const unknownThemeToken = compileStyle({
      utilities: "selected:bg-not-declared",
      state: { selected: false },
    });
    const unknownAliasExpansion = compileStyle({
      theme: { ...DARK_THEME, utilityAliases: { card: "bg-not-declared" } },
      utilities: "focus:card",
      state: { focus: false },
    });

    expect(unknownLaterToken).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(unknownThemeToken).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(unknownAliasExpansion).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
  });

  it("does not reject unavailable capabilities for inactive composed variants", () => {
    const inactiveState = compileStyle({
      utilities: "focus:ansi256:bg-surface",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });
    const activeState = compileStyle({
      utilities: "focus:ansi256:bg-surface",
      state: { focus: true },
      capabilities: { colorDepth: "ansi16" },
    });
    const inactiveCondition = compileStyle({
      utilities: "@compact:mouse:bg-surface",
      conditions: [],
      capabilities: { colorDepth: "ansi16", mouse: false },
    });
    const aliasTheme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "conditional-utility-alias-test",
      utilityAliases: { card: "ansi256:bg-surface" },
    };
    const inactiveAlias = compileStyle({
      theme: aliasTheme,
      utilities: "focus:card",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });
    const activeAlias = compileStyle({
      theme: aliasTheme,
      utilities: "focus:card",
      state: { focus: true },
      capabilities: { colorDepth: "ansi16" },
    });
    const inactiveCustomAlias = compileStyle({
      theme: {
        ...aliasTheme,
        id: "conditional-token-alias-test",
        tokens: { ...aliasTheme.tokens, brand: "accent" },
        tokenAliases: { primary: "brand" },
        utilityAliases: { card: "ansi256:bg-primary" },
      },
      utilities: "focus:card",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
      environment: { noColor: true },
    });

    expect(inactiveState).toMatchObject({ ok: true });
    expect(activeState).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
    });
    expect(inactiveCondition).toMatchObject({ ok: true });
    expect(inactiveAlias).toMatchObject({ ok: true });
    expect(activeAlias).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
    });
    const inactiveCustomCompilation = requireCompilation(inactiveCustomAlias);
    expect(inactiveCustomCompilation.ir.paint).toMatchObject({
      foreground: "default",
      background: "default",
    });
  });

  it("keeps an inactive capability variant from blocking a later fallback", () => {
    const fallback = compileStyle({
      utilities: "focus:ansi256:bg-surface ansi16:bg-accent",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });
    const reverseOrder = compileStyle({
      utilities: "ansi256:focus:bg-surface ansi16:bg-accent",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });

    expect(requireCompilation(fallback).ir.paint.background).toBe("dark-accent");
    expect(requireCompilation(reverseOrder).ir.paint.background).toBe("dark-accent");
  });

  it("gates composed capability aliases on state before admitting unsupported colors", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "composed-state-capability-fallback-test",
      tokens: { ...DARK_THEME.tokens, brand: "truecolor:ff0000" },
      tokenAliases: { primary: "brand" },
      utilityAliases: { card: "bg-primary border-primary" },
    };
    const variants = ["focus:ansi256:card", "ansi256:focus:card"] as const;

    for (const variant of variants) {
      const inactive = compileStyle({
        theme,
        utilities: `${variant} ansi16:bg-surface`,
        state: { focus: false },
        capabilities: { colorDepth: "ansi16" },
      });
      expect(inactive).toMatchObject({ ok: true });
      expect(requireCompilation(inactive).ir.paint).toMatchObject({
        background: "surface",
        border: null,
      });

      const active = compileStyle({
        theme,
        utilities: variant,
        state: { focus: true },
        capabilities: { colorDepth: "ansi16" },
      });
      expect(active).toMatchObject({
        ok: false,
        error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
      });
    }
  });

  it("still rejects an unavailable capability when a later composed variant is active", () => {
    const result = compileStyle({
      utilities: "focus:ansi256:bg-surface selected:ansi256:bg-accent",
      state: { focus: false, selected: true },
      capabilities: { colorDepth: "ansi16" },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
    });
  });

  it("applies a composed capability variant when its state predicate matches", () => {
    const result = compileStyle({
      utilities: "focus:ansi256:bg-surface",
      state: { focus: true },
      capabilities: { colorDepth: "ansi256" },
    });

    expect(requireCompilation(result).ir.paint.background).toBe("surface");
  });

  it("skips an unmatched state recipe before its capability fallback", () => {
    const result = compileStyle({
      theme: {
        ...DARK_THEME,
        id: "state-before-capability-recipe",
        recipes: {
          card: {
            variants: [
              {
                name: "unfocused-truecolor",
                when: { state: { focus: false }, capabilities: { colorDepth: "truecolor" } },
                style: { paint: { background: "accent" } },
              },
            ],
          },
        },
      },
      recipe: "card",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });

    expect(result).toMatchObject({ ok: true });
    expect(requireCompilation(result).appliedVariants).toEqual([]);
  });

  it("evaluates state predicates before unavailable capability fallbacks", () => {
    const inactive = compileStyle({
      utilities: "ansi256:focus:bg-surface",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });
    const active = compileStyle({
      utilities: "ansi256:focus:bg-surface",
      state: { focus: true },
      capabilities: { colorDepth: "ansi16" },
    });

    expect(inactive).toMatchObject({ ok: true });
    expect(active).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
    });
  });

  it("short-circuits every capability requirement after an inactive state predicate", () => {
    const inactive = compileStyle({
      utilities: "focus:mouse:ansi256:bg-surface",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16", mouse: false },
    });
    const active = compileStyle({
      utilities: "focus:mouse:ansi256:bg-surface",
      state: { focus: true },
      capabilities: { colorDepth: "ansi16", mouse: false },
    });

    expect(inactive).toMatchObject({ ok: true });
    expect(active).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
    });
  });

  it("keeps an explicit monochrome environment ahead of conflicting capabilities", () => {
    const compilation = requireCompilation(
      compileStyle({
        utilities: "mono:bg-surface",
        capabilities: { colorDepth: "truecolor" },
        environment: { colorDepth: "monochrome" },
      }),
    );

    expect(compilation.ir.paint.background).toBe("default");
  });

  it("keeps the compiler cache bounded and reusable", () => {
    const compiler = new StyleCompiler({ maxCacheEntries: 2 });
    const first = compiler.compile({ utilities: "p-1" });
    const firstAgain = compiler.compile({ utilities: "p-1" });
    compiler.compile({ utilities: "p-2" });
    compiler.compile({ utilities: "p-3" });

    expect(requireCompilation(first)).toBe(requireCompilation(firstAgain));
    expect(compiler.cacheSize).toBe(2);
  });

  it("selects adaptive theme branches and preserves dark/light identities", () => {
    const dark = requireTheme(resolveTheme(DEFAULT_THEME, { colorScheme: "dark" }));
    const light = requireTheme(resolveTheme(DEFAULT_THEME, { colorScheme: "light" }));
    const fixedDark = requireTheme(resolveTheme(DARK_THEME));
    const fixedLight = requireTheme(resolveTheme(LIGHT_THEME));

    expect(dark.tokens.text).toBe("dark-text");
    expect(light.tokens.text).toBe("light-text");
    expect(fixedDark.mode).toBe("dark");
    expect(fixedLight.mode).toBe("light");
  });

  it("enforces NO_COLOR, ASCII glyphs, and disabled interaction safety", () => {
    const compilation = requireCompilation(
      compileStyle({
        utilities: "fg-text bg-surface border-accent",
        style: { interaction: { disabled: true, pointerEvents: "auto" } },
        environment: { noColor: true, ascii: true },
      }),
    );

    expect(compilation.style.paint.foreground).toBe("default");
    expect(compilation.style.paint.background).toBe("default");
    expect(compilation.style.interaction.pointerEvents).toBe("none");
    expect(compilation.ir.paint.border).toBe("default");
    expect(compilation.ir.glyphProfile).toBe("ascii");
    expect(compilation.glyphs.horizontal).toBe("-");
  });

  it("returns deeply immutable style results", () => {
    const compilation = requireCompilation(
      compileStyle({ utilities: "row grow bold", state: { focus: true } }),
    );

    expect(Object.isFrozen(compilation)).toBe(true);
    expect(Object.isFrozen(compilation.ir)).toBe(true);
    expect(Object.isFrozen(compilation.ir.layout)).toBe(true);
    expect(Object.isFrozen(compilation.ir.paint)).toBe(true);
    expect(Object.isFrozen(compilation.style)).toBe(true);
    expect(Object.isFrozen(compilation.style.layout)).toBe(true);
    expect(Object.isFrozen(compilation.style.paint)).toBe(true);
  });

  it("projects compiled paint into strict CellFrame records", () => {
    const compilation = requireCompilation(
      compileStyle({ utilities: "fg-text bg-surface border-accent bold" }),
    );
    const declared = toDeclaredStyle(compilation.ir);
    const content = toCellFrameStyleInput(compilation.ir, "content", "content");
    const border = toCellFrameStyleInput(compilation.ir, "border", "border");
    const frameResult = composeCellFrame({
      columns: 6,
      frameId: "1",
      links: [],
      rows: 2,
      sceneRevision: "1",
      spans: [
        {
          hitOwner: null,
          id: "border-span",
          linkId: null,
          row: 0,
          semanticOwner: "panel",
          sourceEnd: null,
          sourceStart: null,
          startColumn: 0,
          styleId: "border",
          text: "──────",
          width: 6,
        },
        {
          hitOwner: "text",
          id: "text-span",
          linkId: null,
          row: 1,
          semanticOwner: "panel",
          sourceEnd: 4,
          sourceStart: 0,
          startColumn: 0,
          styleId: "content",
          text: "text",
          width: 4,
        },
      ],
      styles: [border, content],
      themeProfileHash: "0".repeat(64),
      unicodeProfileHash: "0".repeat(64),
    });

    const frame = requireFrame(frameResult);
    expect(declared.paint).toEqual({
      background: "surface",
      emphasis: ["bold"],
      foreground: "dark-text",
    });
    expect(compilation.ir.paint.border).toBe("dark-accent");
    expect(frame.styles).toEqual([
      { attributes: [], background: "default", foreground: "default", id: "0" },
      { attributes: ["bold"], background: "surface", foreground: "dark-accent", id: "1" },
      { attributes: ["bold"], background: "surface", foreground: "dark-text", id: "2" },
    ]);
    expect(frame.spans.map((span) => span.styleId)).toEqual(["1", "2"]);
  });
});
