import type { PickerTheme } from "@synthryn/sypi-coding-agent/extension-api";
import type { RenderContext, RenderedRegion } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { createMcpBoard, type McpBoardAction } from "./board.ts";

const LIST_THEME: PickerTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

function renderContext(regions: RenderedRegion[], row = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: row + region.row });
    },
    offset: (rows): RenderContext => renderContext(regions, row + rows),
  };
}

describe("sypi-mcp shared board composition", () => {
  it("exposes add and selected-row remove actions to pointer activation", () => {
    const results: Array<McpBoardAction | undefined> = [];
    const regions: RenderedRegion[] = [];
    const board = createMcpBoard({
      rows: [{ name: "alpha", status: "active", subtitle: "1 tool", detail: "1 tool" }],
      fg: (_color, text) => text,
      listTheme: LIST_THEME,
      done: (result) => results.push(result),
    });

    board.render(100, renderContext(regions));
    regions
      .find((region) => region.id === "mcp-action-add")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    regions
      .find((region) => region.id === "mcp-action-remove")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(results).toEqual([{ kind: "add" }, { kind: "remove", name: "alpha" }]);
  });

  it("budgets the shared shell to the requested viewport", () => {
    const board = createMcpBoard({
      rows: [{ name: "failed", status: "failed", subtitle: "boom", detail: "full failure" }],
      fg: (_color, text) => text,
      listTheme: LIST_THEME,
      done: () => {},
    });

    const rendered = board.renderViewport?.(40, 6) ?? [];
    expect(rendered.length).toBeLessThanOrEqual(6);
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.join("\n")).toContain("failed");
    expect(rendered.at(-1)).toContain("esc");
  });
});
