import { describe, expect, it } from "vitest";
import { captureFrameText, testRender } from "@sytui/testing";
import { createShowcaseModel, SHOWCASE_THEME } from "../src/index.ts";
import manifestFile from "../sytui.manifest.json" with { type: "json" };
import packageFile from "../package.json" with { type: "json" };

const VIEWPORTS = Object.freeze([
  Object.freeze({ columns: 20, rows: 16 }),
  Object.freeze({ columns: 40, rows: 16 }),
  Object.freeze({ columns: 80, rows: 24 }),
  Object.freeze({ columns: 120, rows: 32 }),
]);

describe("SyTUI showcase consumer", () => {
  it("uses only the public runtime roots", () => {
    expect(manifestFile.publicImports).toEqual(["@sytui/testing", "sytui", "sytui/ui"]);
    expect(JSON.stringify(packageFile).toLowerCase()).not.toContain("sypi");
  });

  it("renders the catalogue at every supported showcase width", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: VIEWPORTS[0],
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      for (const viewport of VIEWPORTS) {
        const resized = await renderer.user.resize(viewport);
        expect(resized.ok).toBe(true);
        expect(renderer.frame.columns).toBe(viewport.columns);
        expect(renderer.frame.rows).toBe(viewport.rows);
      }
      expect(renderer.screen.getByRole("chart", { name: "runtime chart" })).toBeDefined();
      expect(renderer.screen.getByRole("grid", { name: "job table" })).toBeDefined();
      expect(renderer.screen.getByRole("log", { name: "runtime log" })).toBeDefined();
      expect(renderer.screen.getByRole("progressbar", { name: "release progress" })).toBeDefined();
      expect(renderer.screen.getByRole("document", { name: "styled status line" })).toBeDefined();
      expect(captureFrameText(renderer.frame)).toContain("surfaces");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("shares command actions between pointer and keyboard routes", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: { columns: 20, rows: 16 },
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      const drawerButton = regionForRole(renderer, "button", "open catalogue navigation");
      expect((await renderer.user.click(drawerButton.column, drawerButton.row)).ok).toBe(true);
      await renderer.user.idle();
      expect(model.source.getSnapshot().drawerOpen).toBe(true);
      expect((await renderer.user.keyboard("Escape")).ok).toBe(true);
      await renderer.user.idle();
      expect(model.source.getSnapshot().drawerOpen).toBe(false);
      const keyboard = await renderer.user.keyboard("Enter");
      expect(keyboard.ok).toBe(true);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });
});

function regionForRole(
  renderer: ReturnType<typeof testRender>,
  role: string,
  name: string,
): { readonly column: number; readonly row: number } {
  const node = renderer.screen.getByRole(role, { name });
  const nodeId = BigInt(requireNodeId(node.nodeId, `${role} ${name}`));
  const region = renderer.output.interaction.hitRegions.find(
    (candidate) => candidate.targetId === nodeId || candidate.ownerId === nodeId,
  );
  if (region === undefined) throw new Error(`missing hit region for ${role} ${name}`);
  return { column: region.rect.column, row: region.rect.row };
}

function requireNodeId(value: string | undefined, label: string): string {
  if (value === undefined) throw new Error(`missing node ID for ${label}`);
  return value;
}
