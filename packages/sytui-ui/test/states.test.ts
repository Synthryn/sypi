import { DEFAULT_THEME, type StyleTheme } from "@sytui/core";
import { describe, expect, it } from "vitest";

import {
  EmptyState,
  FailureState,
  KeyboardLegend,
  LoadingState,
  Stack,
  type UIElement,
} from "../src/index.ts";
import { renderElement } from "@sytui/jsx";

function requireRender<Value>(result: { readonly ok: boolean; readonly value?: Value }): Value {
  if (!result.ok || result.value === undefined) throw new Error("render failed");
  return result.value;
}

function required<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireText(value: unknown): string {
  if (typeof value !== "string") throw new Error("missing rendered text");
  return value;
}

function semanticValue(state: UIElement): string {
  const semantics = state.props.semantics;
  if (!isRecord(semantics)) throw new Error("missing status semantics");
  const value = semantics.value;
  if (typeof value !== "string") throw new Error("missing status value");
  return value;
}

function renderState(state: UIElement, columns: number, theme?: StyleTheme) {
  return requireRender(
    renderElement(
      Stack({
        style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
        children: state,
      }),
      {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns, rows: 4 },
        ...(theme === undefined ? {} : { theme }),
      },
    ),
  );
}

function styleForText(rendered: ReturnType<typeof renderState>, text: string) {
  const span = rendered.cellFrame.spans.find((candidate) => candidate.text === text.slice(0, 1));
  if (span?.styleId === undefined) throw new Error(`missing style for ${text}`);
  const style = rendered.cellFrame.styles.find((candidate) => candidate.id === span.styleId);
  if (style === undefined) throw new Error(`missing frame style ${span.styleId}`);
  return style;
}

describe("@sytui/ui lifecycle states", () => {
  it.each([20, 40, 80, 120])("keeps %i-column state messages visible", (columns) => {
    const states = [
      EmptyState({ message: "no results" }),
      LoadingState({ message: "loading results..." }),
      FailureState({ message: "results unavailable", description: "retry the request" }),
    ];
    for (const state of states) {
      const rendered = renderState(state, columns);
      const node = required(
        rendered.scene.nodes.find((candidate) => candidate.semantics?.role === "status"),
        `missing status at ${columns}`,
      );
      const placement = rendered.result.layout.placements.find(
        (candidate) => candidate.id === node.id,
      );
      expect(placement).toMatchObject({ visible: true, rect: { width: columns } });
      expect(rendered.cellFrame.spans.map((span) => span.text).join("")).not.toBe("");
    }
  });

  it("keeps loading and failure announcements distinct", () => {
    expect(EmptyState({ message: "no jobs" }).props).toMatchObject({
      semantics: { role: "status", value: "no jobs" },
    });
    expect(LoadingState({ message: "loading" }).props).toMatchObject({
      semantics: {
        role: "status",
        live: "polite",
        name: "loading state",
        value: "loading",
      },
    });
    expect(
      FailureState({ message: "jobs unavailable", description: "retry the request" }).props,
    ).toMatchObject({
      semantics: {
        role: "status",
        live: "assertive",
        name: "failure state",
        value: "jobs unavailable",
        description: "retry the request",
      },
    });
  });

  it("bounds status values without dropping the recovery description", () => {
    const state = FailureState({
      message: `${"m".repeat(65_535)}😀`,
      description: "retry the request",
    });
    expect(state.props).toMatchObject({
      semantics: { description: "retry the request" },
    });
    const value = semanticValue(state);
    expect(value).toHaveLength(65_535);
    expect(value.endsWith("\ud83d")).toBe(false);
  });

  it("keeps blank lifecycle labels and values announced with safe defaults", () => {
    expect(LoadingState({ label: "   ", message: "   " }).props).toMatchObject({
      label: "loading state",
      semantics: { name: "loading state", value: "loading..." },
    });
  });

  it("resolves lifecycle message tones from the active theme", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "state-tone-test-theme",
      tokens: {
        ...DEFAULT_THEME.tokens,
        danger: "magenta",
      },
      branches: {
        ...DEFAULT_THEME.branches,
        dark: {
          ...DEFAULT_THEME.branches?.dark,
          tokens: {
            ...DEFAULT_THEME.branches?.dark?.tokens,
            accent: "yellow",
            muted: "blue",
          },
        },
      },
    };
    const cases = [
      { state: LoadingState({ message: "loading" }), message: "loading", color: "yellow" },
      { state: FailureState({ message: "failed" }), message: "failed", color: "magenta" },
      { state: EmptyState({ message: "empty" }), message: "empty", color: "blue" },
    ] as const;

    for (const { state, message, color } of cases) {
      const defaultRendered = renderState(state, 40);
      const themedRendered = renderState(state, 40, theme);

      expect(styleForText(themedRendered, message).foreground).toBe(color);
      expect(styleForText(themedRendered, message).foreground).not.toBe(
        styleForText(defaultRendered, message).foreground,
      );
      expect(themedRendered.cellFrame.themeProfileHash).not.toBe(
        defaultRendered.cellFrame.themeProfileHash,
      );
    }
  });
});

describe("@sytui/ui keyboard legend", () => {
  const items = [
    { keys: ["Enter"], label: "open" },
    { keys: ["Escape"], label: "close" },
  ] as const;

  it("renders a complete legend and expands from a controlled focus signal", () => {
    const collapsed = KeyboardLegend({ items, expanded: false });
    const focused = KeyboardLegend({ items, focused: true });

    expect(collapsed.props).toMatchObject({
      semantics: { role: "list", value: "2 shortcuts", state: { expanded: false } },
      style: { layout: { direction: "row", overflow: "scroll" } },
    });
    expect(focused.props).toMatchObject({
      semantics: { state: { expanded: true } },
      style: { layout: { direction: "column" } },
    });
    expect(focused.children).toHaveLength(2);
    expect(focused.children[0]?.props).toMatchObject({
      semantics: { role: "listitem", name: "open", value: "Enter" },
    });
    expect(focused.children[0]?.children[0]?.props).toMatchObject({ text: "Enter  open" });
  });

  it("shows an explicit empty legend", () => {
    expect(
      KeyboardLegend({ items: [], emptyLabel: "no key bindings" }).children[0]?.props,
    ).toMatchObject({
      text: "no key bindings",
    });
  });

  it("projects inspectKeymap routes without exposing command identity", () => {
    const inspected = {
      truncated: false,
      legend: [
        {
          commandId: "editor.comment",
          label: "comment line",
          source: "application",
          layer: "application",
          targetId: null,
          disabled: false,
          active: true,
          routes: [
            {
              signature: "Control+k Control+c",
              display: "Ctrl+K Ctrl+C",
              sequence: [],
              multiStroke: true,
            },
          ],
        },
        {
          commandId: "editor.close",
          label: "close editor",
          source: "application",
          layer: "application",
          targetId: null,
          disabled: true,
          active: false,
          routes: [
            {
              signature: "Escape",
              display: "Escape",
              sequence: [],
              multiStroke: false,
            },
          ],
        },
      ],
    } as const;

    const legend = KeyboardLegend({ inspection: inspected, columns: 20 });
    expect(legend.props).toMatchObject({
      semantics: { role: "list", value: "2 shortcuts" },
    });
    expect(legend.children[0]?.props).toMatchObject({
      semantics: {
        role: "listitem",
        name: "comment line",
        value: "Ctrl+K Ctrl+C",
        state: { selected: true, disabled: false },
      },
    });
    expect(legend.children[0]?.props).not.toHaveProperty("commandId");
    expect(legend.children[0]?.children[0]?.props).toMatchObject({
      text: "Ctrl+K Ctrl+C\ncomment line",
    });
    expect(legend.children[1]?.props).toMatchObject({
      semantics: {
        role: "listitem",
        state: { selected: false, disabled: true },
      },
      style: { interaction: { disabled: true }, paint: { foreground: "muted" } },
    });
  });

  it("wraps and clips untrusted entries at a narrow terminal width", () => {
    const legend = KeyboardLegend({
      columns: 20,
      items: [
        {
          keys: ["Control+Shift+P"],
          label: "open the command palette now",
          description: "available from the focused shell",
        },
      ],
    });
    const text = requireText(legend.children[0]?.children[0]?.props.text);
    expect(text.includes("\n")).toBe(true);
    expect(text.split("\n").every((line) => Array.from(line).length <= 20)).toBe(true);
    expect(legend.props).toMatchObject({
      style: { layout: { overflow: "clip" } },
    });
    expect(legend.children[0]?.props).toMatchObject({
      semantics: {
        role: "listitem",
        description: "available from the focused shell",
      },
    });
  });

  it("groups generated inspection entries by active keymap layer", () => {
    const legend = KeyboardLegend({
      showLayers: true,
      inspection: {
        truncated: false,
        layers: [
          {
            id: "editor",
            source: "focused-component",
            precedence: 400,
            active: true,
            commandIds: ["editor.open"],
            bindings: [],
          },
          {
            id: "application",
            source: "application",
            precedence: 200,
            active: true,
            commandIds: ["app.help"],
            bindings: [],
          },
        ],
        legend: [
          {
            commandId: "app.help",
            label: "show help",
            source: "application",
            layer: "application",
            targetId: null,
            disabled: false,
            active: true,
            routes: [{ signature: "?", display: "?", sequence: [], multiStroke: false }],
          },
          {
            commandId: "editor.open",
            label: "open file",
            source: "focused-component",
            layer: "editor",
            targetId: null,
            disabled: false,
            active: true,
            routes: [
              {
                signature: "control+k>o",
                display: "Ctrl+K O",
                sequence: [],
                multiStroke: true,
              },
            ],
          },
        ],
      },
    });

    expect(legend.children[0]?.props.semantics).toMatchObject({ role: "heading" });
    expect(legend.children[1]?.props.semantics).toMatchObject({ role: "listitem" });
    expect(legend.children[2]?.props.semantics).toMatchObject({ role: "heading" });
    expect(legend.children[3]?.props.semantics).toMatchObject({ role: "listitem" });
    expect(legend.children[0]?.props).toMatchObject({
      text: "editor (1)",
      semantics: { role: "heading", name: "editor", value: "1 shortcuts" },
    });
    expect(legend.children[2]?.props).toMatchObject({
      text: "application (1)",
      semantics: { role: "heading", name: "application" },
    });
  });
});
