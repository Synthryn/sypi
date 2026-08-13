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
import { SettingsDirectContentController } from "../src/modes/interactive/components/settings-direct-content.ts";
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
