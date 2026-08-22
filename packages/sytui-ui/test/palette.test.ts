import { ListController } from "@sytui/controllers";
import { describe, expect, it } from "vitest";

import {
  CommandPalette,
  filterCommandPaletteItems,
  MAX_COMMAND_PALETTE_ITEMS,
  MAX_COMMAND_PALETTE_RESULTS,
} from "../src/catalogue/palette.ts";
import { childAt } from "./helpers.ts";

const items = [
  { id: "build", label: "Build project", keywords: ["compile", "check"] },
  { id: "branch", label: "Switch branch", description: "checkout another branch" },
  { id: "logs", label: "Open logs", keywords: ["activity"] },
] as const;

describe("@sytui/ui command palette", () => {
  it("ranks exact, prefix, and keyword fuzzy matches without mutating the source", () => {
    const result = filterCommandPaletteItems(items, "bld");
    expect(result.map((item) => item.id)).toEqual(["build"]);

    const keywordResult = filterCommandPaletteItems(items, "comp");
    expect(keywordResult.map((item) => item.id)).toEqual(["build"]);
    expect(items).toHaveLength(3);
  });

  it("requires every query token and supports slash-separated terms", () => {
    expect(filterCommandPaletteItems(items, "switch/branch").map((item) => item.id)).toEqual([
      "branch",
    ]);
    expect(filterCommandPaletteItems(items, "switch missing")).toEqual([]);
    expect(filterCommandPaletteItems(items, "   ").map((item) => item.id)).toEqual([
      "build",
      "branch",
      "logs",
    ]);
  });

  it("bounds the candidate and result sets", () => {
    const many = Array.from({ length: MAX_COMMAND_PALETTE_ITEMS + 10 }, (_, index) => ({
      id: `item-${index}`,
      label: `Item ${index}`,
    }));
    expect(filterCommandPaletteItems(many, "")).toHaveLength(MAX_COMMAND_PALETTE_RESULTS);
    expect(filterCommandPaletteItems(many, "item", 2)).toHaveLength(2);
  });

  it("keeps controller active selection and arrow navigation visible after filtering", () => {
    const controller = new ListController({
      items: [
        { id: "build", label: "Build project" },
        { id: "branch", label: "Switch branch" },
      ],
      selectedIndex: 1,
    });
    const palette = CommandPalette({
      id: "palette",
      open: true,
      query: "branch",
      items,
      controller,
    });
    const content = childAt(palette, 0);
    const results = childAt(content, 1);

    expect(childAt(results, 0).props).toMatchObject({
      semantics: { role: "listitem", name: "Switch branch", state: { selected: true } },
    });
    expect(results.props.bindings).toHaveProperty("0.commandId", "selection.previous");
    expect(results.props.bindings).toHaveProperty("0.keyboardRoutes.0.keys", ["ArrowUp"]);
    expect(results.props.bindings).toHaveProperty("1.commandId", "selection.next");
    expect(results.props.bindings).toHaveProperty("1.keyboardRoutes.0.keys", ["ArrowDown"]);
  });

  it.each([
    { status: "ready", message: "nothing found", live: "off" },
    { status: "loading", message: "fetching commands", live: "polite" },
    { status: "error", message: "command source failed", live: "assertive" },
  ] as const)(
    "uses semantic $status state instead of a blank result region",
    ({ status, message, live }) => {
      const palette = CommandPalette({
        open: true,
        items,
        query: "does-not-match",
        status,
        emptyLabel: message,
        loadingLabel: message,
        errorLabel: message,
      });
      const result = childAt(childAt(palette, 0), 1);
      expect(result.props).toMatchObject({ semantics: { role: "status", value: message, live } });
    },
  );
});
