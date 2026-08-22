import { describe, expect, it } from "vitest";

import {
  renderResponsiveSurface,
  responsiveVariant,
  type ResponsivePrimitiveInput,
} from "../src/index.ts";

function requireSurface(result: ReturnType<typeof renderResponsiveSurface>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const primitives: readonly ResponsivePrimitiveInput[] = [
  { id: 1n, kind: "sidebar", label: "projects", items: [{ id: 11n, label: "sypi" }] },
  { id: 2n, kind: "navbar", label: "navigation", items: [{ id: 21n, label: "home" }] },
  { id: 3n, kind: "panel", label: "summary", content: ["ready"] },
  { id: 4n, kind: "dialog", label: "confirm", content: ["continue?"] },
  {
    id: 5n,
    kind: "table",
    label: "tasks",
    columns: [
      { id: "name", label: "name" },
      { id: "state", label: "state" },
    ],
    rows: [["build", "ready"]],
  },
  { id: 6n, kind: "chart", label: "progress", points: [0.2, 0.6, 0.9] },
  { id: 7n, kind: "tabs", label: "views", items: [{ id: 71n, label: "overview" }] },
  { id: 8n, kind: "list", label: "files", items: [{ id: 81n, label: "README" }] },
  { id: 9n, kind: "editor", label: "notes", content: ["hello"] },
];

const EXPECTED_VARIANTS = {
  20: {
    sidebar: "drawer",
    table: "records",
    panel: "stacked-panel",
    dialog: "sheet",
    editor: "linear-editor",
  },
  40: { sidebar: "sidebar", table: "table", panel: "panel", dialog: "dialog", editor: "editor" },
  80: { sidebar: "sidebar", table: "table", panel: "panel", dialog: "dialog", editor: "editor" },
  120: { sidebar: "sidebar", table: "table", panel: "panel", dialog: "dialog", editor: "editor" },
} as const;

describe("SyTUI responsive primitives", () => {
  it("chooses structural alternatives at the narrow boundary", () => {
    expect(responsiveVariant("sidebar", 20)).toBe("drawer");
    expect(responsiveVariant("navbar", 20)).toBe("command-strip");
    expect(responsiveVariant("table", 20)).toBe("records");
    expect(responsiveVariant("chart", 20)).toBe("summary");
    expect(responsiveVariant("dialog", 20)).toBe("sheet");
    expect(responsiveVariant("editor", 20)).toBe("linear-editor");
  });

  it("keeps every primitive useful at 20 columns with keyboard escape/help affordances", () => {
    const surface = requireSurface(
      renderResponsiveSurface({
        sessionGeneration: 1n,
        revision: 2n,
        viewport: { columns: 20, rows: 120 },
        primitives,
        focusedId: 4n,
        profile: { ascii: true, noColor: true, highContrast: true, motion: "none" },
      }),
    );

    expect(surface.primitives).toHaveLength(9);
    expect(surface.primitives.every((primitive) => primitive.rect.width <= 20)).toBe(true);
    expect(surface.lines.some((line) => line.includes("[ESC]"))).toBe(true);
    expect(surface.lines.some((line) => line.includes("[ENTER]"))).toBe(true);
    expect(surface.lines.join("\n")).not.toMatch(/[─▁▂▃▄▅▆▇█]/u);
    expect(surface.profile.motion).toBe("none");
  });

  it.each([20, 40, 80, 120] as const)(
    "keeps the complete primitive inventory bounded at %i columns",
    (columns) => {
      const surface = requireSurface(
        renderResponsiveSurface({
          sessionGeneration: 1n,
          revision: 5n,
          viewport: { columns, rows: 128 },
          primitives,
          focusedId: 4n,
          profile: { ascii: true, noColor: true, highContrast: true, motion: "none" },
        }),
      );

      expect(surface.viewport.columns).toBe(columns);
      expect(surface.viewport.rows).toBe(128);
      expect(surface.primitives).toHaveLength(primitives.length);
      expect(surface.primitives.every((primitive) => primitive.lines.length > 0)).toBe(true);
      expect(surface.primitives.every((primitive) => primitive.rect.x >= 0)).toBe(true);
      expect(
        surface.primitives.every((primitive) => primitive.rect.x + primitive.rect.width <= columns),
      ).toBe(true);
      expect(surface.lines.every((line) => line.length <= columns)).toBe(true);

      const expected = EXPECTED_VARIANTS[columns];
      const sidebar = surface.primitives.find((primitive) => primitive.kind === "sidebar");
      const table = surface.primitives.find((primitive) => primitive.kind === "table");
      const panel = surface.primitives.find((primitive) => primitive.kind === "panel");
      const dialog = surface.primitives.find((primitive) => primitive.kind === "dialog");
      const editor = surface.primitives.find((primitive) => primitive.kind === "editor");
      expect(sidebar?.variant).toBe(expected.sidebar);
      expect(table?.variant).toBe(expected.table);
      expect(panel?.variant).toBe(expected.panel);
      expect(dialog?.variant).toBe(expected.dialog);
      expect(editor?.variant).toBe(expected.editor);
    },
  );

  it("uses full structural alternatives at a wide viewport and preserves one revision", () => {
    const surface = requireSurface(
      renderResponsiveSurface({
        sessionGeneration: 1n,
        revision: 3n,
        viewport: { columns: 120, rows: 120 },
        primitives,
        focusedId: 5n,
      }),
    );

    expect(surface.revision).toBe("3");
    expect(surface.primitives.find((primitive) => primitive.kind === "sidebar")?.variant).toBe(
      "sidebar",
    );
    expect(surface.primitives.find((primitive) => primitive.kind === "table")?.variant).toBe(
      "table",
    );
    expect(surface.accessibility.revision).toBe("3");
    expect(surface.accessibilityView.revision).toBe("3");
    expect(surface.textualProjection.length).toBeGreaterThan(0);
  });

  it("opens the accessible sibling view without changing the visual projection", () => {
    const normal = requireSurface(
      renderResponsiveSurface({
        sessionGeneration: 1n,
        revision: 4n,
        viewport: { columns: 40, rows: 20 },
        primitives: [primitives[0]],
        focusedId: 1n,
      }),
    );
    const accessible = requireSurface(
      renderResponsiveSurface({
        sessionGeneration: 1n,
        revision: 4n,
        viewport: { columns: 40, rows: 20 },
        primitives: [primitives[0]],
        focusedId: 1n,
        profile: { accessible: true },
      }),
    );

    expect(accessible.accessibility.revision).toBe(normal.accessibility.revision);
    expect(accessible.accessibilityView.semanticHash).toBe(normal.accessibilityView.semanticHash);
    expect(accessible.lines).toEqual(accessible.accessibilityView.lines);
  });
});
