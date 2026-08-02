import type { RenderContext, RenderedRegion } from "@synthryn/sypi-tui";
import { visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { ReportWorkspaceComponent, type ReportWorkspaceTheme } from "./workspace.ts";

const theme: ReportWorkspaceTheme = {
  accent: (text) => text,
  muted: (text) => text,
  selected: (text) => text,
  warning: (text) => text,
};

function pointerContext(regions: RenderedRegion[]): RenderContext {
  const context: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => context,
  };
  return context;
}

function ready(component: ReportWorkspaceComponent): void {
  component.handleInput("\t");
  for (const character of "focused editor") component.handleInput(character);
  component.handleInput("\t");
  for (const character of "it ignored Enter") component.handleInput(character);
  component.handleInput("\t");
  for (const character of "it sends message") component.handleInput(character);
  component.handleInput("\t");
  for (const character of "open board then press Enter") component.handleInput(character);
}

describe("report workspace", () => {
  it("uses responsive 20, 80, and 160-column projections", () => {
    const component = new ReportWorkspaceComponent({
      context: { platform: "darwin", model: "local/test", repository: "fixture@dev" },
      theme,
      onDone: () => {},
    });
    ready(component);
    const narrow = component.render(20).join("\n");
    const compact = component.render(80).join("\n");
    const wide = component.render(160).join("\n");
    expect(narrow).toContain("report / steps");
    expect(compact).toContain("editor");
    expect(compact).toContain("preview");
    expect(wide).toContain("fields");
    expect(wide).toContain("markdown preview");
    for (const width of [20, 80, 160]) {
      expect(component.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
    }
  });

  it("routes pointer and keyboard context choices through one draft state", () => {
    const keyboardResults: unknown[] = [];
    const keyboard = new ReportWorkspaceComponent({
      context: { platform: "darwin" },
      theme,
      onDone: (draft) => keyboardResults.push(draft),
    });
    ready(keyboard);
    keyboard.handleInput("\t");
    keyboard.handleInput("\t");
    keyboard.handleInput(" ");
    keyboard.handleInput("\r");

    const pointerResults: unknown[] = [];
    const pointer = new ReportWorkspaceComponent({
      context: { platform: "darwin" },
      theme,
      onDone: (draft) => pointerResults.push(draft),
    });
    ready(pointer);
    const regions: RenderedRegion[] = [];
    pointer.render(160, pointerContext(regions));
    regions
      .find((region) => region.id === "report-field:context")
      ?.handlePointer({
        kind: "activate",
        column: 1,
        row: 1,
      });
    pointer.handleInput("\r");

    expect(keyboardResults).toEqual(pointerResults);
    expect(keyboardResults).toEqual([
      expect.objectContaining({ title: "focused editor", context: { platform: "darwin" } }),
    ]);
  });

  it("rejects blank drafts and likely credentials without exporting them", () => {
    const results: unknown[] = [];
    const component = new ReportWorkspaceComponent({
      context: {},
      theme,
      onDone: (draft) => results.push(draft),
    });
    component.handleInput("\r");
    expect(component.render(80).join("\n")).toContain("title: write specific detail");
    ready(component);
    component.handleInput("\t");
    component.handleInput("\t");
    component.handleInput("\t");
    component.handleInput("\t");
    for (const character of " api_key=abcdefghijklmnop") component.handleInput(character);
    component.handleInput("\r");
    expect(component.render(80).join("\n")).toContain("remove likely credential");
    expect(results).toEqual([]);
  });

  it("cancels through escape and pointer dismissal", () => {
    const results: unknown[] = [];
    const component = new ReportWorkspaceComponent({
      context: {},
      theme,
      onDone: (draft) => results.push(draft),
    });
    component.handleInput("\u001b");
    const regions: RenderedRegion[] = [];
    component.render(160, pointerContext(regions));
    regions
      .find((region) => region.id === "report-field:kind")
      ?.handlePointer({
        kind: "dismiss",
        column: 1,
        row: 1,
      });
    expect(results).toEqual([undefined, undefined]);
  });
});
