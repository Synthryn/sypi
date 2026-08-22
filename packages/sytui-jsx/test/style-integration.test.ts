import { describe, expect, it } from "vitest";
import { DARK_THEME, type StyleTheme } from "@sytui/core";

import {
  Text,
  createElement,
  jsx,
  projectElement,
  renderElement,
  type RenderedElement,
} from "../src/index.ts";

function requireRendered(result: ReturnType<typeof renderElement>): RenderedElement {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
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
    expect(projectElement(unknownUtility, baseOptions).ok).toBe(false);

    const unknownStyleKey = createElement("text", {
      style: { unexpected: true },
      text: "bad",
    });
    expect(projectElement(unknownStyleKey, baseOptions).ok).toBe(false);
  });
});
