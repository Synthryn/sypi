import { describe, expect, it } from "vitest";
import { createStyleCompiler, DARK_THEME, type StyleTheme } from "@sytui/core";

import {
  Text,
  compileUIStyle,
  createElement,
  cx,
  jsx,
  projectElement,
  renderElement,
  UIStyleInputError,
  type RenderedElement,
} from "../src/index.ts";

function requireRendered(result: ReturnType<typeof renderElement>): RenderedElement {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireStyleError(value: unknown): UIStyleInputError {
  if (!(value instanceof UIStyleInputError)) throw new Error("style error type mismatch");
  return value;
}

const baseOptions = {
  baseRevision: null,
  revision: 1n,
  sessionGeneration: 1n,
  viewport: { columns: 20, rows: 4 },
} as const;

describe("JSX style authoring integration", () => {
  it("lowers utilities and typed styles to the same frame", () => {
    const utility = jsx(Text, {
      id: "title",
      text: "same",
      style: { utilities: "fg-text bg-surface bold" },
    });
    const typed = jsx(Text, {
      id: "title",
      text: "same",
      style: {
        paint: { background: "surface", emphasis: ["bold"], foreground: "text" },
      },
    });

    const utilityFrame = requireRendered(
      renderElement(utility, { ...baseOptions, theme: DARK_THEME }),
    ).cellFrame;
    const typedFrame = requireRendered(
      renderElement(typed, { ...baseOptions, theme: DARK_THEME }),
    ).cellFrame;

    expect(utilityFrame).toEqual(typedFrame);
  });

  it("accepts className as a utility alias and composes it before explicit utilities", () => {
    const className = jsx(Text, {
      id: "class-name",
      text: "same",
      className: cx("fg-text bg-surface bold"),
    });
    const utilities = jsx(Text, {
      id: "class-name",
      text: "same",
      style: { utilities: "fg-text bg-surface bold" },
    });
    const merged = jsx(Text, {
      id: "merged-class-name",
      text: "merged",
      className: "bg-surface",
      style: { utilities: "bg-accent" },
    });

    expect(
      requireRendered(renderElement(className, { ...baseOptions, theme: DARK_THEME })).cellFrame,
    ).toEqual(
      requireRendered(renderElement(utilities, { ...baseOptions, theme: DARK_THEME })).cellFrame,
    );
    expect(
      requireRendered(renderElement(merged, { ...baseOptions, theme: DARK_THEME })).cellFrame
        .styles,
    ).toContainEqual(expect.objectContaining({ background: "cyan" }));
  });

  it("composes recipes, conditions, and variants before scene admission", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-style-recipe-theme",
      recipes: {
        badge: {
          base: { paint: { background: "surface" } },
          variants: [
            {
              name: "compact",
              style: { paint: { foreground: "accent" }, layout: { padding: 1 } },
              when: { conditions: ["compact"] },
            },
          ],
        },
      },
    };
    const recipe = jsx(Text, {
      id: "badge",
      text: "badge",
      style: {
        conditions: ["compact"],
        recipe: "badge",
        variant: { paint: { emphasis: ["bold"] } },
      },
    });
    const typed = jsx(Text, {
      id: "badge",
      text: "badge",
      style: {
        layout: { padding: 1 },
        paint: { background: "surface", emphasis: ["bold"], foreground: "accent" },
      },
    });

    const recipeFrame = requireRendered(renderElement(recipe, { ...baseOptions, theme })).cellFrame;
    const typedFrame = requireRendered(renderElement(typed, { ...baseOptions, theme })).cellFrame;

    expect(recipeFrame).toEqual(typedFrame);
  });

  it("keeps utility and typed frames equal across responsive and color paths", () => {
    const styleEnvironmentCases = [{}, { ascii: true, noColor: true }] as const;
    for (const styleEnvironment of styleEnvironmentCases) {
      for (const columns of [20, 80]) {
        const options = {
          ...baseOptions,
          styleEnvironment,
          viewport: { columns, rows: 4 },
        };
        const utility = jsx(Text, {
          id: "responsive",
          responsive: { narrowText: "narrow", wideText: "wide" },
          style: { utilities: "fg-text bg-surface bold" },
        });
        const typed = jsx(Text, {
          id: "responsive",
          responsive: { narrowText: "narrow", wideText: "wide" },
          style: {
            paint: { background: "surface", emphasis: ["bold"], foreground: "text" },
          },
        });
        expect(
          requireRendered(renderElement(utility, { ...options, theme: DARK_THEME })).cellFrame,
        ).toEqual(
          requireRendered(renderElement(typed, { ...options, theme: DARK_THEME })).cellFrame,
        );
      }
    }
  });

  it("rejects unknown utilities and unknown style keys at the JSX boundary", () => {
    const unknownUtility = jsx(Text, { text: "bad", style: { utilities: "not-a-utility" } });
    expect(projectElement(unknownUtility, baseOptions)).toMatchObject({
      ok: false,
      error: { received: [expect.stringContaining("not-a-utility")] },
    });

    const unknownStyleKey = createElement("text", {
      style: { unexpected: true },
      text: "bad",
    });
    expect(projectElement(unknownStyleKey, baseOptions)).toMatchObject({
      ok: false,
      error: { received: [expect.stringContaining("unexpected")] },
    });

    const invalidStyleValue = createElement("text", {
      style: { paint: { foreground: 42 } },
      text: "bad",
    });
    expect(projectElement(invalidStyleValue, baseOptions)).toMatchObject({
      ok: false,
      error: { received: [expect.stringContaining("42")] },
    });
  });

  it("throws typed style diagnostics with the rejected path and remedy", () => {
    let thrown: unknown;
    try {
      compileUIStyle({ utilities: "not-a-utility" }, createStyleCompiler());
    } catch (cause: unknown) {
      thrown = cause;
    }

    const styleError = requireStyleError(thrown);
    expect(styleError).toBeInstanceOf(UIStyleInputError);
    expect(styleError).toMatchObject({
      code: "style-unknown-utility",
      path: "style.utilities",
      received: "not-a-utility",
      coreCode: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    });
    expect(styleError.message).toContain("choose");

    expect(() => compileUIStyle({ unexpected: true }, createStyleCompiler())).toThrowError(
      UIStyleInputError,
    );
  });

  it("validates className at the same bounded style boundary", () => {
    expect(() =>
      compileUIStyle(undefined, createStyleCompiler(), undefined, undefined, 42),
    ).toThrowError(UIStyleInputError);

    let thrown: unknown;
    try {
      compileUIStyle(undefined, createStyleCompiler(), undefined, undefined, "not-a-utility");
    } catch (cause: unknown) {
      thrown = cause;
    }
    expect(requireStyleError(thrown)).toMatchObject({
      code: "style-unknown-utility",
      path: "className",
      received: "not-a-utility",
    });
  });

  it("validates later conditional tokens and prefixed theme aliases before scene admission", () => {
    const unknownConditional = jsx(Text, {
      id: "conditional-unknown",
      text: "bad",
      className: cx("row", "focus:not-a-utility"),
    });
    expect(projectElement(unknownConditional, baseOptions)).toMatchObject({
      ok: false,
      error: { received: [expect.stringContaining("not-a-utility")] },
    });

    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-prefixed-alias-theme",
      tokens: { ...DARK_THEME.tokens, brand: "cyan" },
      utilityAliases: { card: "bg-brand border-brand" },
    };
    const compiled = compileUIStyle(
      { conditions: ["compact"] },
      createStyleCompiler({ theme }),
      { colorDepth: "ansi256", mouse: true },
      { focus: true, focusWithin: false, selected: false, active: false, disabled: false },
      cx("focus:ansi256:mouse:@compact:card", "bold"),
    );

    expect(compiled).toMatchObject({
      layout: { direction: "column" },
      paint: { background: "cyan", emphasis: ["bold"] },
    });
  });

  it("composes bounded state and capability prefixes around a theme alias", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-compound-alias-theme",
      tokens: { ...DARK_THEME.tokens, brand: "accent" },
      utilityAliases: { card: "bg-brand border-brand" },
    };
    const compiled = compileUIStyle(
      undefined,
      createStyleCompiler({ theme }),
      { colorDepth: "ansi256", mouse: true },
      { focus: true, focusWithin: false, selected: true, active: false, disabled: false },
      "focus:mouse:card selected:ansi256:card",
    );

    expect(compiled).toMatchObject({ paint: { background: "accent" } });
  });

  it("keeps nested custom aliases and token aliases on the public class path", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-nested-custom-alias-theme",
      tokens: { ...DARK_THEME.tokens, brand: "truecolor:ff0000" },
      tokenAliases: { primary: "brand" },
      utilityAliases: {
        card: "p-1 bg-primary border-primary",
        selectedCard: "selected:ansi256:card",
      },
    };
    const element = jsx(Text, {
      id: "nested-custom-alias",
      text: "card",
      className: cx("selectedCard", "ansi16:bg-surface"),
    });

    const rendered = requireRendered(
      renderElement(element, {
        ...baseOptions,
        theme,
        styleEnvironment: { colorDepth: "ansi16" },
      }),
    );

    expect(rendered.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "black", foreground: "default" }),
    );
    expect(rendered.cellFrame.styles).not.toContainEqual(
      expect.objectContaining({ foreground: "truecolor:ff0000" }),
    );
  });

  it("keeps capability fallbacks quiet when an inactive state branch cannot run", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-capability-fallback-theme",
      tokens: { ...DARK_THEME.tokens, brand: "truecolor:ff0000" },
    };
    const element = jsx(Text, {
      id: 9n,
      text: "fallback",
      className: cx("focus:ansi256:bg-brand", "bg-surface"),
    });

    const rendered = requireRendered(
      renderElement(element, {
        ...baseOptions,
        theme,
        styleEnvironment: { colorDepth: "ansi16" },
      }),
    );

    expect(rendered.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "black" }),
    );
  });

  it("applies an explicit false recipe state and switches it on focus", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-false-state-recipe-theme",
      branches: {
        dark: { tokens: { text: "white", muted: "yellow", accent: "red" } },
      },
      recipes: {
        "focus-state": {
          base: { paint: { foreground: "text" } },
          variants: [
            {
              name: "unfocused",
              when: { state: { focus: false } },
              style: { paint: { foreground: "muted" } },
            },
            {
              name: "focused",
              when: { state: { focus: true } },
              style: { paint: { foreground: "accent" } },
            },
          ],
        },
      },
    };
    const element = jsx(Text, {
      id: 7n,
      text: "state",
      style: { recipe: "focus-state", interaction: { focusable: true } },
    });

    const unfocused = requireRendered(renderElement(element, { ...baseOptions, theme }));
    const focused = requireRendered(
      renderElement(element, { ...baseOptions, theme, focusedNodeId: 7n }),
    );

    expect(unfocused.cellFrame.styles).toContainEqual(
      expect.objectContaining({ foreground: "yellow" }),
    );
    expect(focused.cellFrame.styles).toContainEqual(expect.objectContaining({ foreground: "red" }));
  });
});
