import type { RenderContext, RenderedRegion } from "@synthryn/sypi-tui";
import { describe, expect, test } from "vitest";
import { ExtensionSelectorComponent } from "../src/modes/interactive/components/extension-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function context(regions: RenderedRegion[]): RenderContext {
  const current: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => current,
  };
  return current;
}

describe("ExtensionSelectorComponent", () => {
  test("selects the highlighted option through keyboard navigation", () => {
    initTheme("dark");
    const selected: string[] = [];
    const selector = new ExtensionSelectorComponent(
      "extensions",
      ["first", "second"],
      (option) => selected.push(option),
      () => {},
    );

    selector.handleInput("j");
    selector.handleInput("\n");

    expect(selected).toEqual(["second"]);
  });

  test("does not select an absent option from an empty list", () => {
    initTheme("dark");
    const selected: string[] = [];
    const selector = new ExtensionSelectorComponent(
      "extensions",
      [],
      (option) => selected.push(option),
      () => {},
    );

    selector.handleInput("j");
    selector.handleInput("\n");

    expect(selected).toEqual([]);
  });

  test("shows mouse selection affordance and an actionable empty state", () => {
    initTheme("dark");
    const selector = new ExtensionSelectorComponent(
      "extensions",
      [],
      () => {},
      () => {},
    );

    const lines = selector.render(80).map((line) => stripAnsi(line));

    expect(lines.some((line) => line.includes("no extensions available"))).toBe(true);
    expect(lines.some((line) => line.includes("click") && line.includes("select"))).toBe(true);
    expect(lines.some((line) => line.includes("cancel"))).toBe(true);
  });

  test("keeps the selection and legend visible on a short viewport", () => {
    initTheme("dark");
    const options = Array.from({ length: 10 }, (_unused, index) => `option-${index}`);
    const selector = new ExtensionSelectorComponent(
      "extensions",
      options,
      () => {},
      () => {},
    );
    for (let step = 0; step < options.length - 1; step += 1) selector.handleInput("j");

    const lines = selector.renderViewport(80, 12).map((line) => stripAnsi(line));

    expect(lines.length).toBeLessThanOrEqual(12);
    expect(lines.some((line) => line.includes("→ option-9"))).toBe(true);
    expect(lines.some((line) => line.includes("(10/10)"))).toBe(true);
    expect(lines.some((line) => line.includes("navigate"))).toBe(true);
  });

  test("re-measures chrome when the viewport width changes", () => {
    initTheme("dark");
    const options = Array.from({ length: 10 }, (_unused, index) => `option-${index}`);
    const selector = new ExtensionSelectorComponent(
      "extensions",
      options,
      () => {},
      () => {},
    );
    for (let step = 0; step < options.length - 1; step += 1) selector.handleInput("j");

    const wide = selector.renderViewport(80, 12).map((line) => stripAnsi(line));
    expect(wide.length).toBeLessThanOrEqual(12);
    expect(wide.some((line) => line.includes("→ option-9"))).toBe(true);

    const narrow = selector.renderViewport(50, 8).map((line) => stripAnsi(line));
    expect(narrow.length).toBeLessThanOrEqual(8);
    expect(narrow.some((line) => line.includes("→ option-9"))).toBe(true);
    expect(narrow.some((line) => line.includes("(10/10)"))).toBe(true);
  });

  test("publishes pointer regions that hover-select and activate options", () => {
    initTheme("dark");
    const selected: string[] = [];
    const selector = new ExtensionSelectorComponent(
      "extensions",
      ["first", "second", "third"],
      (option) => selected.push(option),
      () => {},
    );

    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    const secondRow = regions.find((region) => region.id === "extension-option-1");
    expect(secondRow).toBeDefined();
    expect(secondRow?.activateOnRelease).toBe(true);

    secondRow?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(stripAnsi(selector.render(80).join("\n"))).toContain("→ second");
    expect(selected).toEqual([]);

    secondRow?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(selected).toEqual(["second"]);
  });

  test("publishes regions for the windowed rows on a short viewport", () => {
    initTheme("dark");
    const options = Array.from({ length: 10 }, (_unused, index) => `option-${index}`);
    const selected: string[] = [];
    const selector = new ExtensionSelectorComponent(
      "extensions",
      options,
      (option) => selected.push(option),
      () => {},
    );
    for (let step = 0; step < options.length - 1; step += 1) selector.handleInput("j");

    const regions: RenderedRegion[] = [];
    selector.renderViewport(80, 12, context(regions));
    const lastRow = regions.find((region) => region.id === "extension-option-9");
    expect(lastRow).toBeDefined();
    lastRow?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(selected).toEqual(["option-9"]);
  });
});
