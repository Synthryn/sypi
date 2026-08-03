import { describe, expect, test } from "vitest";
import { ExtensionSelectorComponent } from "../src/modes/interactive/components/extension-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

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
});
