import {
  type RenderContext,
  type RenderedRegion,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import {
  createToolsToggle,
  type ToolsPickResult,
  type ToolsPickScope,
} from "../src/core/subagent-roster-ui.ts";

const identityTheme: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

const workScope: ToolsPickScope = {
  roleId: "quick",
  profile: "work",
  editingBase: false,
  canEditBase: true,
};

function regionsInto(regions: RenderedRegion[]): RenderContext {
  return {
    publish: (region): void => {
      regions.push(region);
    },
    offset: (rows, columns = 0): RenderContext => ({
      publish: (region): void => {
        regions.push({ ...region, row: region.row + rows, column: region.column + columns });
      },
      offset: (moreRows, moreColumns = 0): RenderContext =>
        regionsInto(regions).offset(rows + moreRows, columns + moreColumns),
    }),
  };
}

describe("subagent tools shared multi-select", () => {
  it("preserves row and save pointer IDs with exact ordered results", () => {
    let result: ToolsPickResult | undefined;
    const toggle = createToolsToggle(
      ["read", "edit"],
      new Set(["read"]),
      workScope,
      identityTheme,
      (next) => {
        result = next;
      },
    );
    const regions: RenderedRegion[] = [];

    toggle.render(60, regionsInto(regions));
    expect(regions.map((region) => region.id)).toEqual([
      "select-item-0",
      "select-item-1",
      "tools-save",
    ]);
    regions
      .find((region) => region.id === "select-item-1")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    const rerendered: RenderedRegion[] = [];
    toggle.render(60, regionsInto(rerendered));
    rerendered
      .find((region) => region.id === "tools-save")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(result).toEqual({ kind: "save", tools: ["read", "edit"] });
  });

  it("preserves bulk selection, base editing, cancellation, and narrow widths", () => {
    const results: ToolsPickResult[] = [];
    const toggle = createToolsToggle(
      ["read", "edit"],
      new Set(["read"]),
      workScope,
      identityTheme,
      (next) => results.push(next),
    );

    toggle.handleInput?.("a");
    toggle.handleInput?.("\r");
    toggle.handleInput?.("b");
    toggle.handleInput?.("q");

    expect(results).toEqual([
      { kind: "save", tools: ["read", "edit"] },
      { kind: "editBase" },
      { kind: "cancel" },
    ]);
    expect(toggle.render(20).every((line) => visibleWidth(line) <= 20)).toBe(true);
  });
});
