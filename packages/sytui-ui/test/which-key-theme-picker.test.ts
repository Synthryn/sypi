import { DEFAULT_THEME, defineKeymap, type StyleEnvironment } from "@sytui/core";
import { renderElement, type UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { ThemePicker, ThemePreview, WhichKey } from "../src/index.ts";
import { requireRender } from "./helpers.ts";

function compileInspection() {
  const result = defineKeymap([
    { id: "palette.open", title: "open palette", source: "application", keys: "g p" },
    { id: "session.save", title: "save session", source: "application", keys: "ctrl+s" },
  ]);
  if (!result.ok) throw new Error(result.error.code);
  return result.value.inspection;
}

function selectedState(element: UIElement | undefined): boolean | undefined {
  const state: unknown = semanticsRecord(element)?.["state"];
  if (!isRecord(state)) return undefined;
  const selected: unknown = state["selected"];
  return typeof selected === "boolean" ? selected : undefined;
}

function semanticsRecord(
  element: UIElement | undefined,
): Readonly<Record<string, unknown>> | undefined {
  const semantics: unknown = property(element, "semantics");
  return isRecord(semantics) ? semantics : undefined;
}

function semanticField(element: UIElement | undefined, key: string): unknown {
  return semanticsRecord(element)?.[key];
}

function property(element: UIElement | undefined, key: string): unknown {
  const props: unknown = element?.props;
  return isRecord(props) ? props[key] : undefined;
}

function bindings(element: UIElement | undefined): readonly unknown[] {
  const value: unknown = property(element, "bindings");
  return Array.isArray(value) ? value : [];
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

describe("@sytui/ui which-key", () => {
  it("projects inspected routes as actionable keyboard and pointer options", () => {
    const view = WhichKey({ inspection: compileInspection(), prefix: "G", columns: 20 });
    expect(semanticField(view, "role")).toBe("listbox");
    expect(view.children).toHaveLength(2);
    const row = view.children[1];
    expect(semanticField(row, "role")).toBe("option");
    expect(bindings(row)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "which-key.select",
          actionId: "palette.open",
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );
    expect(bindings(row)).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "selection.next" })]),
    );
  });

  it("keeps repeated command routes as distinct rows", () => {
    const inspection = duplicateInspection();
    const view = WhichKey({ id: "shortcuts", inspection });

    expect(view.children).toHaveLength(2);
    expect(property(view.children[0], "id")).toBe("shortcuts:which-key-row:key-palette.open");
    expect(property(view.children[1], "id")).toBe("shortcuts:which-key-row:index-1");
    expect(bindings(view.children[0])).toEqual(
      expect.arrayContaining([expect.objectContaining({ actionId: "palette.open" })]),
    );
  });

  it("keeps empty, truncated, and reduced-motion states explicit", () => {
    const view = WhichKey({
      inspection: { ...compileInspection(), legend: [], truncated: true },
      reducedMotion: true,
    });
    expect(view.children.map((child) => property(child, "text"))).toEqual([
      "no shortcuts",
      "some shortcuts omitted",
    ]);
    expect(semanticField(view, "description")).toContain("static presentation");
  });
});

describe("@sytui/ui theme picker", () => {
  const environment: StyleEnvironment = {
    ascii: true,
    noColor: true,
    reducedMotion: true,
  };
  const dark = { ...DEFAULT_THEME, id: "dark-custom", mode: "dark" as const };
  const light = { ...DEFAULT_THEME, id: "light-custom", mode: "light" as const };

  it("renders a selected theme with keyboard and pointer parity", () => {
    const picker = ThemePicker({
      themes: [
        { id: "dark", label: "dark", theme: dark },
        { id: "light", label: "light", theme: light },
      ],
      selectedId: "light",
      environment,
    });
    expect(semanticField(picker, "value")).toBe("light");
    expect(selectedState(picker.children[1])).toBe(true);
    expect(bindings(picker.children[1])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "theme.select",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );
    expect(semanticField(picker.children.at(-1), "description")).toContain("colour is disabled");
  });

  it("renders duplicate options with stable scoped IDs and paired routes", () => {
    const picker = ThemePicker({
      id: "themes",
      columns: 80,
      showPreview: false,
      themes: [
        { id: "same", label: "dark", theme: dark },
        { id: "same", label: "light", theme: light },
      ],
    });
    const first = picker.children[0];
    const second = picker.children[1];
    expect(property(first, "id")).toBe("themes:theme-option:key-same");
    expect(property(second, "id")).toBe("themes:theme-option:index-1");
    expect(bindings(first)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actionId: "themes:theme-option-action:key-same",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );
    expect(bindings(second)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actionId: "themes:theme-option-action:index-1",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );

    const rendered = requireRender(
      renderElement(picker, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 80, rows: 8 },
      }),
    );
    const options = rendered.scene.nodes.filter((node) => node.semantics?.role === "option");
    expect(options).toHaveLength(2);
    const actionIds = options.map(
      (node) => node.bindings.find((binding) => binding.commandId === "theme.select")?.actionId,
    );
    expect(new Set(actionIds).size).toBe(2);
    expect(actionIds.every((actionId) => actionId !== undefined)).toBe(true);
    for (const node of options) {
      const action = node.bindings.find((binding) => binding.commandId === "theme.select");
      expect(action).toBeDefined();
      expect(action?.keyboardRoutes).toEqual([{ keys: ["Enter"] }, { keys: [" "] }]);
      expect(action?.pointerRoutes).toEqual([{ gesture: "activate", button: "primary" }]);
    }
  });

  it("bounds a preview and reports ascii, no-color, and motion semantics", () => {
    const preview = ThemePreview({ theme: dark, environment, maxTokens: 1, maxGlyphs: 1 });
    expect(semanticField(preview, "value")).toContain("no color");
    expect(semanticField(preview, "value")).toContain("ascii glyphs");
    expect(semanticField(preview, "value")).toContain("reduced motion");
    expect(preview.children.length).toBeLessThanOrEqual(5);
  });
});

function duplicateInspection() {
  const inspection = compileInspection();
  const first = inspection.legend[0];
  if (first === undefined) throw new Error("missing inspection route");
  return { ...inspection, legend: [first, first] };
}
