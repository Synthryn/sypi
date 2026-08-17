import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createSyPiSettingsSurface,
  SyTuiSettingsSurface,
  type SyTuiSettingsSurfaceOptions,
} from "../src/sytui-settings-surface.ts";
import { SettingsList, type SettingItem } from "../src/components/settings-list.ts";
import type { Component } from "../src/tui.ts";
import type { RenderContext, RenderedRegion } from "../src/pointer-regions.ts";
import { visibleWidth } from "../src/utils.ts";

const theme = {
  label: (text: string) => text,
  value: (text: string) => text,
  description: (text: string) => text,
  cursor: "→ ",
  hint: (text: string) => text,
};

function options(
  items: readonly SettingItem[],
  overrides: Partial<SyTuiSettingsSurfaceOptions> = {},
): SyTuiSettingsSurfaceOptions {
  return {
    items,
    maxVisible: 5,
    theme,
    onChange: () => undefined,
    onCancel: () => undefined,
    ...overrides,
  };
}

function makeContext(regions: RenderedRegion[]): RenderContext {
  return {
    publish: (region) => regions.push(region),
    offset: () => makeContext(regions),
  };
}

function legacyComponent(): Component {
  return { render: () => ["legacy path"], invalidate: () => undefined };
}

void describe("SyTUI SyPi settings adapter", () => {
  void it("keeps the old component as the exact flag-off rollback path", () => {
    const legacy = legacyComponent();
    const selected = createSyPiSettingsSurface({
      useSyTui: false,
      legacy,
      settings: options([]),
    });

    assert.equal(selected, legacy);
    assert.deepEqual(selected.render(20), ["legacy path"]);
  });

  void it("renders the selected scalar surface through the public SyTUI tree", () => {
    const items: SettingItem[] = [
      { id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] },
      { id: "motion", label: "Motion", currentValue: "full", values: ["full", "reduced"] },
    ];
    const surface = new SyTuiSettingsSurface(options(items));
    const legacy = new SettingsList(
      items.map((item) => ({ ...item })),
      5,
      theme,
      () => undefined,
      () => undefined,
    );

    assert.deepEqual(surface.render(60), legacy.render(60));
    assert.ok(surface.render(20).every((line) => visibleWidth(line) <= 20));
  });

  void it("keeps keyboard and mouse activation equivalent", () => {
    const changes: string[] = [];
    const surface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: (id, value) => changes.push(`${id}:${value}`),
      }),
    );
    const regions: RenderedRegion[] = [];
    surface.render(40, makeContext(regions));
    surface.inputLayer.handleInput({ type: "key", data: "\r" });
    assert.deepEqual(changes, ["theme:light"]);

    regions[0]?.handlePointer({ kind: "activate", column: 2, row: 0 });
    assert.deepEqual(changes, ["theme:light", "theme:dark"]);
  });

  void it("restores the prior value when the application command fails", () => {
    let fail = true;
    const surface = new SyTuiSettingsSurface(
      options([{ id: "theme", label: "Theme", currentValue: "dark", values: ["dark", "light"] }], {
        onChange: () => {
          if (fail) throw new Error("settings backend unavailable");
        },
      }),
    );

    surface.handleInput("\r");
    assert.ok(surface.render(60).some((line) => line.includes("settings backend unavailable")));
    assert.ok(surface.render(60).some((line) => line.includes("dark")));

    fail = false;
    surface.handleInput("\r");
    assert.ok(!surface.render(60).some((line) => line.includes("update failed")));
    assert.ok(surface.render(60).some((line) => line.includes("light")));
  });

  void it("supports empty and cancel states with a deterministic narrow projection", () => {
    let cancelled = 0;
    const surface = new SyTuiSettingsSurface(options([], { onCancel: () => (cancelled += 1) }));
    assert.ok(surface.render(20).some((line) => line.includes("no settings")));
    surface.handleInput("\u001b");
    assert.equal(cancelled, 1);
    assert.ok(surface.render(20).every((line) => visibleWidth(line) <= 20));
  });
});
