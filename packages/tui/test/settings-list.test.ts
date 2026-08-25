import assert from "node:assert";
import { describe, it } from "node:test";
import {
  SettingsList,
  type SettingItem,
  type SettingsListOptions,
} from "../src/components/settings-list.ts";
import type { Component } from "../src/tui.ts";
import type { RenderContext, RenderedRegion } from "../src/pointer-regions.ts";
import { visibleWidth } from "../src/utils.ts";

const testTheme = {
  label: (text: string) => text,
  value: (text: string) => text,
  description: (text: string) => text,
  cursor: "→ ",
  hint: (text: string) => text,
  group: (text: string) => `GROUP:${text}`,
};

const noop = (): void => {};

function makeList(items: SettingItem[], options: SettingsListOptions = {}): SettingsList {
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

  void it("renders resolved responsive legends, including cancel for empty lists", () => {
    const searchable = makeList(
      [{ id: "a", label: "Alpha", currentValue: "on", values: ["on", "off"] }],
      { enableSearch: true },
    );
    const searchableLegend = searchable.render(100).join("\n");
    assert.match(searchableLegend, /up\/down\/wheel move/);
    assert.match(searchableLegend, /type search/);
    assert.match(searchableLegend, /enter\/space\/click change/);
    assert.match(searchableLegend, /right-click cancel/);

    const plain = makeList([
      { id: "a", label: "Alpha", currentValue: "on", values: ["on", "off"] },
    ]);
    const plainLegend = plain.render(100).join("\n");
    assert.match(plainLegend, /pgup\/pgdn page/);
    assert.match(plainLegend, /enter\/space\/click change/);
    assert.match(plainLegend, /right-click cancel/);

    const empty = makeList([], { enableSearch: true });
    const narrow = empty.render(20);
    assert.ok(narrow.some((line) => line.includes("cancel")));
    assert.ok(narrow.every((line) => visibleWidth(line) <= 20));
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

  void it("passes the host row budget to a viewport-aware submenu", () => {
    const viewports: number[] = [];
    const submenu: Component = {
      render: () => ["fallback"],
      renderViewport: (_width, rows) => {
        viewports.push(rows);
        return Array.from({ length: rows }, () => "submenu body");
      },
      invalidate: noop,
    };
    const list = makeList([
      { id: "submenu", label: "Submenu", currentValue: "open", submenu: () => submenu },
    ]);

    list.handleInput("\r");
    list.setMaxVisible(18);

    assert.equal(list.render(60).length, 18);
    assert.deepEqual(viewports, [18]);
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

  void it("lets a host clarify values without mutating the setting", () => {
    const item: SettingItem = {
      id: "enabled",
      label: "Enabled",
      currentValue: "true",
      values: ["true", "false"],
    };
    const list = makeList([item], {
      formatValue: (setting) => (setting.currentValue === "true" ? "on" : "off"),
    });

    assert.ok(list.render(40).some((line) => line.includes("on")));
    assert.equal(item.currentValue, "true");
  });

  void it("lets a row own persistence for settings with local state", () => {
    const changes: string[] = [];
    const item: SettingItem = {
      id: "enabled",
      label: "Enabled",
      currentValue: "true",
      values: ["true", "false"],
      onChange: (value) => changes.push(value),
    };
    const list = makeList([item]);

    list.handleInput("\r");

    assert.equal(item.currentValue, "false");
    assert.deepEqual(changes, ["false"]);
  });

  void it("renders group structure separately from setting rows", () => {
    const regions: RenderedRegion[] = [];
    const context = (row = 0): RenderContext => ({
      publish: (region) => regions.push({ ...region, row: row + region.row }),
      offset: (rows, _columns = 0) => context(row + rows),
    });
    const list = new SettingsList(
      [
        { id: "theme", label: "Theme", currentValue: "dark", group: "appearance" },
        { id: "motion", label: "Motion", currentValue: "smooth", group: "appearance" },
        { id: "images", label: "Images", currentValue: "on", group: "media" },
      ],
      5,
      testTheme,
      noop,
      noop,
      { showDescription: false, showHint: false },
    );

    const lines = list.render(60, context());
    assert.equal(lines[0], "GROUP:  ── appearance");
    assert.ok(lines[1]?.startsWith("  → Theme"));
    assert.equal(lines[3], "GROUP:  ── media");
    assert.equal(regions.find((region) => region.id === "settings-item-motion")?.row, 2);
    assert.equal(regions.find((region) => region.id === "settings-item-images")?.row, 4);
    assert.equal(
      regions.every((region) => region.activateOnRelease),
      true,
    );
  });

  void it("can give groups breathing room without breaking pointer rows", () => {
    const regions: RenderedRegion[] = [];
    const list = new SettingsList(
      [
        { id: "theme", label: "Theme", currentValue: "dark", group: "appearance" },
        { id: "images", label: "Images", currentValue: "on", group: "media" },
      ],
      5,
      testTheme,
      noop,
      noop,
      { showDescription: false, showHint: false, groupSpacing: 1 },
    );

    const renderContext = (row = 0): RenderContext => ({
      publish: (region) => regions.push({ ...region, row: row + region.row }),
      offset: (rows, _columns = 0) => renderContext(row + rows),
    });
    const lines = list.render(60, renderContext());
    assert.equal(lines[0], "GROUP:  ── appearance");
    assert.equal(lines[2], "");
    assert.equal(lines[3], "GROUP:  ── media");
    assert.equal(regions.find((region) => region.id === "settings-item-images")?.row, 4);
  });

  void it("pages by keyboard and clamps wheel momentum at the ends", () => {
    const regions: RenderedRegion[] = [];
    const renderContext: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => renderContext,
    };
    const list = new SettingsList(
      ["one", "two", "three", "four", "five"].map((id) => ({
        id,
        label: id,
        currentValue: "on",
      })),
      3,
      testTheme,
      noop,
      noop,
      { showDescription: false, showHint: false },
    );
    assert.equal(list.pointerPolicy, "full");

    list.render(40, renderContext);
    regions[0]?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    assert.equal(list.selectedItemId(), "one");

    list.handleInput("\x1b[6~");
    list.handleInput("\x1b[6~");
    assert.equal(list.selectedItemId(), "five");

    regions.length = 0;
    list.render(40, renderContext);
    regions.at(-1)?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    assert.equal(list.selectedItemId(), "five");

    list.handleInput("\x1b[B");
    assert.equal(list.selectedItemId(), "one");
  });
});
