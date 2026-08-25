import {
  type Component,
  type RenderContext,
  type RenderedRegion,
  type SettingItem,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import { SettingsPanel, type SettingsPanelTheme } from "../src/core/tui/settings-panel.ts";

function renderContext(regions: RenderedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        row: rowOffset + region.row,
        column: columnOffset + region.column,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      renderContext(regions, rowOffset + rows, columnOffset + columns),
  };
}

function identityTheme(): SettingsPanelTheme {
  return {
    label: (text): string => text,
    value: (text): string => text,
    description: (text): string => text,
    cursor: "> ",
    hint: (text): string => text,
    group: (text): string => `group:${text}`,
  };
}

function submenu(done: (value?: string) => void, onDispose: () => void): Component {
  return {
    render: (width): string[] => [`submenu ${width}`],
    handleInput: (data): void => {
      if (data === "x") done("updated");
      if (data === "\u001b") done();
    },
    invalidate: (): void => {},
    dispose: onDispose,
  };
}

describe("core/tui SettingsPanel", () => {
  it("renders grouped values responsively and keeps pointer rows interactive", () => {
    const onChange = vi.fn<(id: string, value: string) => void>();
    const items: SettingItem[] = [
      {
        id: "theme",
        label: "Theme",
        currentValue: "dark",
        values: ["dark", "light"],
        group: "appearance",
      },
      {
        id: "motion",
        label: "Motion",
        currentValue: "smooth",
        group: "appearance",
      },
      {
        id: "network",
        label: "Network timeout",
        currentValue: "30 seconds",
        group: "connections",
      },
    ];
    const panel = new SettingsPanel({
      items,
      theme: identityTheme(),
      groupSpacing: 1,
      showDescription: false,
      showHint: false,
      onChange,
    });
    expect(panel.getValue("theme")).toBe("dark");
    expect(panel.pointerPolicy).toBe("full");
    expect(panel.inputLayer.pointerPolicy).toBe("full");
    const regions: RenderedRegion[] = [];
    const lines = panel.render(20, renderContext(regions));
    const readableLines = panel.render(40);

    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(readableLines.join("\n")).toContain("group:  ── appearance");
    expect(readableLines.join("\n")).toContain("dark");
    expect(regions).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "settings-item-theme" })]),
    );

    regions
      .find((region) => region.id === "settings-item-theme")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(items[0]?.currentValue).toBe("light");
    expect(onChange).toHaveBeenCalledWith("theme", "light");
  });

  it("supports explicit search, current-value formatting, and safe empty states", () => {
    const items: SettingItem[] = [
      { id: "alpha", label: "Alpha", currentValue: "true" },
      { id: "beta", label: "Beta", currentValue: "false" },
    ];
    const panel = new SettingsPanel({
      items,
      theme: identityTheme(),
      enableSearch: true,
      explicitSearch: true,
      showDescription: false,
      formatValue: (item): string => (item.currentValue === "true" ? "on" : "off"),
      noMatchMessage: "nothing matched",
    });

    panel.handleInput("\u001b[B");
    expect(panel.selectedItemId()).toBe("beta");
    panel.beginSearch();
    panel.handleInput("z");
    expect(panel.render(18).join("\n")).toContain("nothing matched");
    panel.clearSearch();
    expect(panel.selectedItemId()).toBe("beta");
    expect(panel.render(18).join("\n")).toContain("off");

    const empty = new SettingsPanel({
      items: [],
      theme: identityTheme(),
      emptyStateMessage: "none yet",
    });
    expect(empty.render(18).join("\n")).toContain("none yet");
  });

  it("keeps submenu ownership, mouse focus, and keyboard behavior aligned", () => {
    const onChange = vi.fn<(id: string, value: string) => void>();
    const onCancel = vi.fn<() => void>();
    const onDispose = vi.fn<() => void>();
    const items: SettingItem[] = [
      { id: "first", label: "First", currentValue: "one" },
      {
        id: "nested",
        label: "Nested",
        currentValue: "before",
        submenu: (_currentValue, done) => submenu(done, onDispose),
      },
    ];
    const panel = new SettingsPanel({
      items,
      theme: identityTheme(),
      showDescription: false,
      onChange,
      onCancel,
    });

    panel.focused = false;
    panel.handleInput("\u001b[B");
    expect(panel.selectedItemId()).toBe("first");

    const regions: RenderedRegion[] = [];
    panel.render(30, renderContext(regions));
    regions
      .find((region) => region.id === "settings-item-nested")
      ?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(panel.focused).toBe(true);
    expect(panel.selectedItemId()).toBe("nested");

    regions
      .find((region) => region.id === "settings-item-nested")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(panel.isSubmenuOpen()).toBe(true);
    expect(panel.render(30).join("\n")).toContain("submenu 30");
    panel.handleInput("x");

    expect(items[1]?.currentValue).toBe("updated");
    expect(onChange).toHaveBeenCalledWith("nested", "updated");
    expect(onDispose).toHaveBeenCalledOnce();

    panel.handleInput("\u001b");
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("fits a viewport, exposes lifecycle state, and disposes an open submenu", () => {
    const onDispose = vi.fn<() => void>();
    const panel = new SettingsPanel({
      items: [
        {
          id: "nested",
          label: "Nested",
          currentValue: "before",
          submenu: (_currentValue, done) => submenu(done, onDispose),
        },
      ],
      theme: identityTheme(),
    });
    const regions: RenderedRegion[] = [];
    panel.render(30, renderContext(regions));
    regions[0]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(panel.isSubmenuOpen()).toBe(true);
    expect(panel.renderViewport(12, 2).length).toBeLessThanOrEqual(2);

    panel.dispose();
    panel.dispose();
    panel.handleInput("x");

    expect(onDispose).toHaveBeenCalledOnce();
    expect(panel.focused).toBe(false);
    expect(panel.pointerPolicy).toBe("none");
    expect(panel.inputLayer.pointerPolicy).toBe("none");
    expect(panel.render(30)).toEqual([]);
  });
});
