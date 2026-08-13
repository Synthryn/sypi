import {
  type CancelGesture,
  type RenderContext,
  type RenderedRegion,
  type SettingItem,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SettingsContentComponent,
  SettingsContribution,
} from "../src/core/tui/settings-contributions.ts";
import {
  DebugCopyComponent,
  DebugLogComponent,
} from "../src/modes/interactive/components/settings-debug.ts";
import {
  createCategorySettingsList,
  createSettingsCategoryRail,
  SettingsDirectContentController,
} from "../src/modes/interactive/components/settings-direct-content.ts";
import { SettingsSearchComponent } from "../src/modes/interactive/components/settings-search.ts";
import type { SettingsCategory } from "../src/modes/interactive/components/settings-catalog.ts";
import {
  SelectSubmenu,
  TextSettingSubmenu,
} from "../src/modes/interactive/components/settings-submenus.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

function renderContext(regions: RenderedRegion[]): RenderContext {
  const current: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => current,
  };
  return current;
}

describe("settings shared component migrations", () => {
  beforeEach(() => {
    initTheme("dark");
  });

  it("keeps fuzzy catalog search while using shared picker interaction", () => {
    const selected: string[] = [];
    const items: SettingItem[] = [
      {
        id: "http-idle-timeout",
        label: "HTTP idle timeout",
        description: "maximum idle gap",
        currentValue: "30 sec",
        values: ["30 sec"],
      },
      {
        id: "transport",
        label: "transport",
        currentValue: "auto",
        values: ["auto"],
      },
    ];
    const search = new SettingsSearchComponent({
      items,
      categoryLabel: () => "integrations",
      onSelect: (id) => selected.push(id),
      onClose: vi.fn<() => void>(),
    });
    for (const character of "htidl") search.handleInput(character);

    const regions: RenderedRegion[] = [];
    const lines = search.render(48, renderContext(regions));
    expect(lines.join("\n")).toContain("HTTP idle timeout");
    expect(lines.every((line) => visibleWidth(line) <= 48)).toBe(true);
    expect(regions.some((region) => region.id === "settings-search-result-0")).toBe(true);

    search.handleInput("\r");
    expect(selected).toEqual(["http-idle-timeout"]);
  });

  it("keeps a text editor active when its submit callback leaves it mounted", () => {
    const submitted: string[] = [];
    const cancelled = vi.fn<() => void>();
    const submenu = new TextSettingSubmenu(
      "custom setting",
      "enter a custom value",
      "",
      (value) => submitted.push(value),
      cancelled,
    );
    for (const character of "value") submenu.handleInput(character);
    submenu.handleInput("\r");
    for (const character of " two") submenu.handleInput(character);
    submenu.handleInput("\r");

    expect(submitted).toEqual(["value", "value two"]);
    expect(submenu.render(40).join("\n")).toContain("custom setting");
    submenu.handleInput("\u001b");
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("preserves picker selection callbacks and pointer ids", () => {
    const selections: string[] = [];
    const previews: string[] = [];
    const submenu = new SelectSubmenu(
      "mode",
      "choose a mode",
      [
        { value: "one", label: "one" },
        { value: "two", label: "two" },
      ],
      "two",
      (value) => selections.push(value),
      vi.fn<() => void>(),
      (value) => previews.push(value),
    );
    expect(previews).toEqual([]);

    const regions: RenderedRegion[] = [];
    submenu.render(40, renderContext(regions));
    expect(regions.some((region) => region.id === "select-item-1")).toBe(true);
    submenu.handleInput("\u001b[A");
    submenu.handleInput("\r");
    expect(previews).toEqual(["one"]);
    expect(selections).toEqual(["one"]);
  });

  it("adapts the category rail to the shared picker without changing its contract", () => {
    const selections: { readonly category: SettingsCategory; readonly open: boolean }[] = [];
    const cancelled = vi.fn<() => void>();
    const rail = createSettingsCategoryRail({
      categories: ["profiles", "appearance", "advanced"],
      selected: "appearance",
      label: (category) => category,
      description: (category) => `${category} settings`,
      select: (category, open) => selections.push({ category, open }),
      cancel: cancelled,
    });
    rail.setMaxVisible(5);

    const regions: RenderedRegion[] = [];
    const lines = rail.render(20, renderContext(regions));
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(regions.some((region) => region.id === "select-item-1")).toBe(true);

    regions
      .find((region) => region.id === "select-item-2")
      ?.handlePointer({ kind: "hover", column: 0, row: 0 });
    regions
      .find((region) => region.id === "select-item-2")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(selections).toEqual([
      { category: "advanced", open: false },
      { category: "advanced", open: true },
    ]);

    rail.handleInput("\u001b");
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("keeps grouped dynamic settings immediate and nested through the shared picker adapter", () => {
    const changes: { readonly id: string; readonly value: string }[] = [];
    const submenuInputs: string[] = [];
    const close = vi.fn<() => void>();
    const list = createCategorySettingsList({
      categoryLabel: "advanced",
      items: [
        {
          id: "mode",
          group: "advanced",
          label: "mode",
          currentValue: "off",
          values: ["off", "on"],
        },
        {
          id: "network-timeout",
          group: "network",
          label: "network timeout",
          currentValue: "30 sec",
          searchTerms: "idle transport",
          values: ["30 sec", "60 sec"],
        },
        {
          id: "custom",
          group: "network",
          label: "custom value",
          currentValue: "before",
          submenu: (currentValue, done) => ({
            render: () => [`nested ${currentValue}`],
            invalidate: () => {},
            handleInput: (data) => {
              submenuInputs.push(data);
              if (data === "x") done("after");
            },
          }),
        },
      ],
      changeSetting: (id, value) => changes.push({ id, value }),
      close,
      initialItemId: "mode",
    });
    list.setMaxVisible(8);

    const regions: RenderedRegion[] = [];
    const rendered = list.render(40, renderContext(regions));
    expect(rendered.join("\n")).toContain("── network");
    expect(regions.some((region) => region.id === "settings-item-network-timeout")).toBe(true);

    regions
      .find((region) => region.id === "settings-item-mode")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(changes).toEqual([{ id: "mode", value: "on" }]);

    regions
      .find((region) => region.id === "settings-item-custom")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(list.isSubmenuOpen()).toBe(true);
    expect(list.render(40).join("\n")).toContain("nested before");
    list.handleInput("x");
    expect(submenuInputs).toEqual(["x"]);
    expect(list.isSubmenuOpen()).toBe(false);
    expect(list.selectedItemId()).toBe("custom");
    expect(changes.at(-1)).toEqual({ id: "custom", value: "after" });

    list.handleInput("i");
    list.handleInput("d");
    list.handleInput("l");
    expect(list.selectedItemId()).toBe("network-timeout");
    const narrow = list.render(20);
    expect(narrow.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(narrow.join("\n")).toContain("network");

    list.clearSearch();
    list.handleInput("\u001b");
    expect(close).toHaveBeenCalledOnce();
  });

  it("defaults debug capture dialogs to cancel and runs explicit confirmations", async () => {
    const writeLog = vi.fn<() => string>(() => "/tmp/debug.log");
    const logNotices: string[] = [];
    const cancelled = vi.fn<() => void>();
    const cancelDialog = new DebugLogComponent(
      writeLog,
      (message) => logNotices.push(message),
      cancelled,
    );
    cancelDialog.handleInput("\r");
    expect(writeLog).not.toHaveBeenCalled();
    expect(cancelled).toHaveBeenCalledOnce();

    const confirmed = vi.fn<() => void>();
    const confirmDialog = new DebugLogComponent(
      writeLog,
      (message) => logNotices.push(message),
      confirmed,
    );
    confirmDialog.handleInput("\u001b[A");
    confirmDialog.handleInput("\r");
    expect(writeLog).toHaveBeenCalledOnce();
    expect(logNotices).toEqual(["debug: wrote log to /tmp/debug.log"]);
    expect(confirmed).toHaveBeenCalledOnce();

    const copyNotices: string[] = [];
    const copy = new DebugCopyComponent(
      async () => true,
      (message) => copyNotices.push(message),
      vi.fn<() => void>(),
    );
    copy.handleInput("\u001b[A");
    copy.handleInput("\r");
    await Promise.resolve();
    expect(copyNotices).toEqual(["debug: copied safe report to clipboard"]);
  });

  it("owns direct settings content through the shared focus scope", () => {
    const inputs: string[] = [];
    const viewportRows: number[] = [];
    const settled = vi.fn<(gesture: CancelGesture) => void>();
    const disposed = vi.fn<() => void>();
    const content: SettingsContentComponent = {
      render: () => ["extension content"],
      handleInput: (data) => inputs.push(data),
      invalidate: vi.fn<() => void>(),
      dispose: disposed,
      setViewportRows: (rows) => viewportRows.push(rows),
      cancelClaim: {
        rung: "focused-layer",
        isActive: () => true,
        settle: settled,
      },
    };
    const contribution: SettingsContribution = {
      id: "extension-settings-test",
      category: "extension-test",
      label: "test",
      description: "test settings",
      currentValue: "open",
      open: vi.fn<() => void>(),
      content: () => content,
    };
    const contributions = new Map<SettingsCategory, SettingsContribution>([
      ["extension-test", contribution],
    ]);
    const renders = vi.fn<() => void>();
    const closes = vi.fn<() => void>();
    const controller = new SettingsDirectContentController(contributions, renders, closes);

    expect(controller.render("extension-test", 40, true)).toEqual(["extension content"]);
    controller.handleInput("extension-test", "x");
    controller.setViewportRows("extension-test", 7, true);
    controller.cancelOrDismiss("extension-test", "\u001b");
    expect(inputs).toEqual(["x"]);
    expect(viewportRows).toEqual([7]);
    expect(settled).toHaveBeenCalledOnce();
    expect(closes).not.toHaveBeenCalled();

    controller.dispose();
    expect(disposed).toHaveBeenCalledOnce();
  });
});
