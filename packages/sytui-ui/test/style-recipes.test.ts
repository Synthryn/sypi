import { createStyleStateSnapshot, DARK_THEME, type StyleTheme } from "@sytui/core";
import {
  cx,
  renderElement,
  type RenderedElement,
  type SceneRenderOptions,
  type UIElement,
} from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { Button, FailureState, Input, LoadingState, Text } from "../src/index.ts";

const baseOptions = {
  baseRevision: null,
  revision: 1n,
  sessionGeneration: 1n,
  viewport: { columns: 40, rows: 8 },
} as const;

function requireRendered(result: ReturnType<typeof renderElement>): RenderedElement {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function render(element: UIElement, options: Partial<SceneRenderOptions> = {}) {
  return requireRendered(renderElement(element, { ...baseOptions, ...options }));
}

function requireTarget(rendered: RenderedElement, role: "button" | "textbox"): bigint {
  const target = rendered.interaction.targets.find((candidate) => {
    const node = rendered.scene.nodes.find(
      (sceneNode) => sceneNode.id === String(candidate.nodeId),
    );
    return node?.semantics?.role === role;
  });
  if (target === undefined) throw new Error(`missing ${role} target`);
  return target.nodeId;
}

describe("@sytui/ui semantic visual recipes", () => {
  it("gives buttons and inputs visible focus and disabled states", () => {
    const buttonElement = Button({
      id: "save",
      label: "Save",
      children: Text({ text: "Save" }),
    });
    const buttonBaseline = render(buttonElement);
    const buttonId = requireTarget(buttonBaseline, "button");
    const buttonState = createStyleStateSnapshot({
      interaction: buttonBaseline.interaction,
      focusedNodeId: buttonId,
    });
    const focusedButton = render(buttonElement, {
      focusedNodeId: buttonId,
      styleState: buttonState,
    });

    expect(focusedButton.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "yellow", attributes: ["inverse"] }),
    );

    const disabledButton = render(
      Button({ id: "disabled", label: "Disabled", disabled: true, children: Text({ text: "x" }) }),
    );
    expect(disabledButton.cellFrame.styles).toContainEqual(
      expect.objectContaining({ foreground: "cyan", attributes: ["dim"] }),
    );

    const inputElement = Input({ id: "query", label: "Query", value: "hello" });
    const inputBaseline = render(inputElement);
    const inputId = requireTarget(inputBaseline, "textbox");
    const inputState = createStyleStateSnapshot({
      interaction: inputBaseline.interaction,
      focusedNodeId: inputId,
    });
    const focusedInput = render(inputElement, {
      focusedNodeId: inputId,
      styleState: inputState,
    });

    expect(focusedInput.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "black", attributes: ["inverse"] }),
    );
  });

  it("keeps lifecycle distinctions when colors are unavailable", () => {
    const options = { styleEnvironment: { ascii: true, noColor: true } };
    const loading = render(LoadingState({ message: "loading" }), options);
    const failure = render(FailureState({ message: "failed" }), options);

    expect(loading.cellFrame.styles).toContainEqual(
      expect.objectContaining({ foreground: "default", attributes: ["dim"] }),
    );
    expect(failure.cellFrame.styles).toContainEqual(
      expect.objectContaining({ foreground: "default", attributes: ["bold"] }),
    );
    expect(loading.result.styleEnvironment).toMatchObject({ ascii: true, noColor: true });
  });

  it("lets caller utilities override the catalogue default", () => {
    const rendered = render(
      Button({ className: "bg-danger", label: "Delete", children: Text({ text: "Delete" }) }),
    );

    expect(rendered.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "red" }),
    );
  });

  it("keeps custom recipe surfaces and composed aliases on the public path", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "ui-custom-recipe-theme",
      utilityAliases: { card: "p-1 fg-brand" },
      tokens: { ...DARK_THEME.tokens, brand: "red" },
      recipes: {
        "app-button": {
          base: { paint: { background: "surface" } },
          variants: [
            {
              name: "focus",
              when: { state: { focus: true } },
              style: { paint: { background: "warning" } },
            },
          ],
        },
      },
    };
    const element = Button({
      id: 11n,
      label: "Apply",
      className: cx("card", "focus:ansi256:underline"),
      style: { recipe: "app-button" },
    });

    const baseline = render(element, { theme, styleEnvironment: { colorDepth: "ansi16" } });
    const focused = render(element, {
      theme,
      focusedNodeId: 11n,
      styleEnvironment: { colorDepth: "ansi256" },
    });

    expect(baseline.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "black", foreground: "red" }),
    );
    expect(focused.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "yellow", attributes: ["underline"] }),
    );
  });
});
