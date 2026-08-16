import {
  type RenderContext,
  type RenderedRegion,
  type SelectItem,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import {
  createAgentPicker,
  PICKER_HINT,
  type AgentAction,
} from "../src/core/subagent-roster-ui.ts";

const theme: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

const items: SelectItem[] = [
  { value: "reviewer", label: "reviewer", description: "review changes" },
  { value: "quick", label: "quick", description: "small focused tasks" },
];

function regionsInto(regions: RenderedRegion[], rows = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: region.row + rows });
    },
    offset: (moreRows): RenderContext => regionsInto(regions, rows + moreRows),
  };
}

describe("subagent roster picker", () => {
  it("filters through the shared searchable picker and preserves action keys", () => {
    const results: Array<AgentAction | undefined> = [];
    const picker = createAgentPicker(items, theme, (result) => results.push(result));

    picker.handleInput?.("b");
    picker.handleInput?.("e");
    picker.handleInput?.("u");
    const rendered = picker.render(50).join("\n");
    expect(rendered).toContain("quick");
    expect(rendered).not.toContain("reviewer");

    picker.handleInput?.("\r");
    expect(results).toEqual([
      { kind: "task", name: "reviewer" },
      { kind: "edit", name: "reviewer" },
      { kind: "use", name: "quick" },
    ]);
    picker.dispose?.();
  });

  it("keeps pointer selection and q cancellation aligned with the legacy contract", () => {
    const results: Array<AgentAction | undefined> = [];
    const regions: RenderedRegion[] = [];
    const picker = createAgentPicker(items, theme, (result) => results.push(result));

    picker.render(50, regionsInto(regions));
    regions
      .find((region) => region.id === "picker-item-1")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    picker.handleInput?.("q");

    expect(results).toEqual([{ kind: "use", name: "quick" }, undefined]);
    expect(picker.render(50).at(-1)).toBe(PICKER_HINT);
    picker.dispose?.();
  });

  it("renders responsive picker chrome without overflowing narrow terminals", () => {
    const picker = createAgentPicker(items, theme, () => {});

    for (const width of [50, 20, 8, 1]) {
      expect(picker.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
    }
    picker.dispose?.();
  });
});
