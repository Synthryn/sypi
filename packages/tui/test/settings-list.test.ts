import assert from "node:assert";
import { describe, it } from "node:test";
import { SettingsList, type SettingItem } from "../src/components/settings-list.ts";
import type { Component } from "../src/tui.ts";

const testTheme = {
  label: (text: string) => text,
  value: (text: string) => text,
  description: (text: string) => text,
  cursor: "→ ",
  hint: (text: string) => text,
};

const noop = (): void => {};

function makeList(items: SettingItem[], options = {}): SettingsList {
  return new SettingsList(items, 5, testTheme, noop, noop, options);
}

void describe("SettingsList", () => {
  void it("hides the search row until a query exists", () => {
    const list = makeList(
      [{ id: "a", label: "Alpha", currentValue: "on", values: ["on", "off"] }],
      {
        enableSearch: true,
      },
    );

    const before = list.render(60);
    assert.ok(!before.some((line) => line.startsWith("> ")));

    list.handleInput("a");
    list.handleInput("l");
    const after = list.render(60);
    assert.ok(after.some((line) => line.startsWith("> al")));
  });

  void it("renders the lowercase two-space legend", () => {
    const searchable = makeList(
      [{ id: "a", label: "Alpha", currentValue: "on", values: ["on", "off"] }],
      { enableSearch: true },
    );
    assert.ok(searchable.render(80).includes("  type to search  enter/space change  esc cancel"));

    const plain = makeList([
      { id: "a", label: "Alpha", currentValue: "on", values: ["on", "off"] },
    ]);
    assert.ok(plain.render(80).includes("  enter/space change  esc cancel"));
  });

  void it("marks a clipped value with an ellipsis", () => {
    const list = makeList([
      {
        id: "model",
        label: "Model",
        currentValue: "a-very-long-model-identifier-that-cannot-fit",
        values: [],
      },
    ]);
    const row = list.render(24).find((line) => line.includes("Model"));
    assert.ok(row !== undefined && row.includes("…"));
  });

  void it("reports the selected item id and an open submenu", () => {
    const submenu: Component = {
      render: () => ["submenu body"],
      invalidate: noop,
      handleInput: noop,
    };
    const list = makeList(
      [
        { id: "a", label: "Alpha", currentValue: "on", values: ["on", "off"] },
        { id: "b", label: "Beta", currentValue: "open", submenu: () => submenu },
      ],
      { initialItemId: "b" },
    );

    assert.equal(list.selectedItemId(), "b");
    assert.equal(list.isSubmenuOpen(), false);

    list.handleInput("\r");
    assert.equal(list.isSubmenuOpen(), true);
    // selection under the submenu is unchanged, so a rebuilt host list can keep it
    assert.equal(list.selectedItemId(), "b");
  });

  void it("lets a split host own the detail and footer rows", () => {
    const list = makeList(
      [{ id: "a", label: "Alpha", currentValue: "on", description: "selected detail" }],
      { showDescription: false, showHint: false },
    );
    const lines = list.render(60).join("\n");
    assert.ok(!lines.includes("selected detail"));
    assert.ok(!lines.includes("type to search"));
  });
});
