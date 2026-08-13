import { describe, expect, it } from "vitest";
import {
  categorizeSetting,
  orderSettingsWithCategories,
  resolveSettingsDeepLink,
  settingsCategories,
} from "../src/modes/interactive/components/settings-catalog.ts";
import { categoryIconSet } from "../src/modes/interactive/components/settings-selector-presentation.ts";
import {
  validateSettingsContributions,
  validateSettingsTabs,
  type SettingsContribution,
} from "../src/core/tui/settings-contributions.ts";

describe("Settings catalog", () => {
  it("keeps categories stable while preserving settings inside each category", () => {
    const ordered = orderSettingsWithCategories([
      { id: "quiet-startup", label: "Quiet startup", currentValue: "false" },
      { id: "theme", label: "Appearance", currentValue: "maple" },
      { id: "editor-padding", label: "Editor padding", currentValue: "0" },
      { id: "models", label: "Models", currentValue: "open" },
    ]);
    expect(ordered.map((item) => item.id)).toEqual([
      "models",
      "theme",
      "editor-padding",
      "quiet-startup",
    ]);
    expect(ordered.map((item) => item.group)).toEqual([
      "provider & model",
      "theme & display",
      "layout",
      "startup & updates",
    ]);
  });

  it("accepts category and setting deep links without treating unknown paths as a route", () => {
    expect(resolveSettingsDeepLink("appearance/theme")).toEqual({
      category: "appearance",
      settingId: "theme",
    });
    expect(resolveSettingsDeepLink("provider")).toEqual({ category: "models" });
    expect(resolveSettingsDeepLink("doctor")).toEqual({ category: "diagnostics" });
    expect(resolveSettingsDeepLink("system-prompt")).toEqual({
      category: "profiles",
      settingId: "profile:prompt.custom",
    });
    expect(resolveSettingsDeepLink("not-a-setting")).toBeUndefined();
    expect(categorizeSetting("custom-setting")).toBe("advanced");
  });

  it("keeps extension tabs ordered and lets rows target them", () => {
    const tab = {
      id: "extension-lab" as const,
      label: "Lab",
      description: "Experimental controls",
      icon: "gauge" as const,
      order: 1,
    };
    const tabs = validateSettingsTabs([tab], new Set(settingsCategories()));
    const row: SettingsContribution = {
      id: "extension-lab-mode",
      tab: tab.id,
      category: tab.id,
      group: "Experiments",
      label: "Lab mode",
      description: "Enable the experimental mode",
      currentValue: "off",
      values: ["off", "on"],
      change: () => {},
    };
    const contributions = validateSettingsContributions(
      [row],
      new Set(),
      new Set([...settingsCategories(), ...tabs.keys()]),
    );
    const ordered = orderSettingsWithCategories(
      [{ id: row.id, label: row.label, currentValue: row.currentValue, group: row.group }],
      new Map([[row.id, tab.id]]),
      tabs,
    );
    expect(settingsCategories([...tabs.values()]).at(-2)).toBe(tab.id);
    expect(settingsCategories([...tabs.values()]).at(-1)).toBe("debug");
    expect(contributions.get(row.id)?.tab).toBe(tab.id);
    expect(ordered[0]?.group).toBe("Experiments");
    expect(resolveSettingsDeepLink("extension-lab/lab-mode", new Set(tabs.keys()))).toEqual({
      category: tab.id,
      settingId: "lab-mode",
    });
  });

  it("categorizes update-check as an interaction setting", () => {
    expect(categorizeSetting("update-check")).toBe("interaction");
    expect(categorizeSetting("star-invite")).toBe("advanced");
  });

  it("gives context, tools, files, and shell their own host tabs", () => {
    expect(settingsCategories().slice(0, 9)).toEqual([
      "profiles",
      "models",
      "appearance",
      "interaction",
      "context",
      "tools",
      "files",
      "shell",
      "integrations",
    ]);
    expect(categorizeSetting("autocompact")).toBe("context");
    expect(categorizeSetting("skill-commands")).toBe("tools");
    expect(categorizeSetting("session-dir")).toBe("files");
    expect(categorizeSetting("shell")).toBe("shell");
    expect(settingsCategories()).not.toContain("system-prompt");
    expect(settingsCategories()).toContain("debug");
    expect(settingsCategories().at(-1)).toBe("debug");
    const icons = categoryIconSet();
    expect(icons.debug).not.toBe(icons.diagnostics);
    expect(Object.values(icons).filter((icon) => icon === icons.debug)).toHaveLength(1);
    expect(categorizeSetting("debug-environment")).toBe("debug");
    expect(categorizeSetting("debug-usage")).toBe("debug");
    expect(categorizeSetting("debug-network")).toBe("debug");
    expect(categorizeSetting("debug-recovery")).toBe("debug");
    expect(categorizeSetting("debug-mode")).toBe("advanced");
  });

  it("keeps model choices focused and routes transport to integrations", () => {
    expect(categorizeSetting("models")).toBe("models");
    expect(categorizeSetting("thinking")).toBe("models");
    expect(categorizeSetting("transport")).toBe("integrations");
    expect(categorizeSetting("http-idle-timeout")).toBe("integrations");
    expect(categorizeSetting("http-proxy")).toBe("integrations");
    expect(categorizeSetting("websocket-timeout")).toBe("integrations");
    expect(categorizeSetting("model-catalog")).toBe("integrations");
    expect(categorizeSetting("motion")).toBe("appearance");
    expect(categorizeSetting("discovery-enabled")).toBe("tools");

    const ordered = orderSettingsWithCategories([
      { id: "http-idle-timeout", label: "HTTP idle timeout", currentValue: "30s" },
      { id: "models", label: "Find provider or model", currentValue: "open" },
      { id: "thinking", label: "Thinking level", currentValue: "off" },
      { id: "transport", label: "Transport", currentValue: "auto" },
    ]);
    expect(ordered.map((item) => item.id)).toEqual([
      "models",
      "thinking",
      "http-idle-timeout",
      "transport",
    ]);
    expect(ordered.map((item) => item.group)).toEqual([
      "provider & model",
      "thinking",
      "network & transport",
      "network & transport",
    ]);
  });

  it("categorizes dynamic permission rows under permissions, not advanced", () => {
    expect(categorizeSetting("permission-ruleset-home")).toBe("permissions");
    expect(categorizeSetting("permission-ruleset-work")).toBe("permissions");
    expect(categorizeSetting("permission-add-rule")).toBe("permissions");
    expect(categorizeSetting("custom-setting")).toBe("advanced");
  });

  it("gives active-profile controls their own searchable tab", () => {
    expect(settingsCategories()).not.toContain("agent");
    expect(categorizeSetting("profile:compaction.autoCompact")).toBe("agent");
    expect(categorizeSetting("profile:verify.doneGate")).toBe("agent");
    expect(resolveSettingsDeepLink("behavior")).toEqual({ category: "profiles" });
  });

  it("orders host-owned extension routes by their declared Settings category", () => {
    const contribution: SettingsContribution = {
      id: "extension-provider-routing",
      category: "models",
      label: "Provider routing",
      description: "Choose a preferred upstream provider",
      currentValue: "open",
      open: () => {},
    };
    const contributions = validateSettingsContributions([contribution], new Set(["models"]));
    const ordered = orderSettingsWithCategories(
      [
        { id: "quiet-startup", label: "Quiet startup", currentValue: "false" },
        { id: contribution.id, label: contribution.label, currentValue: contribution.currentValue },
      ],
      new Map([...contributions.values()].map((entry) => [entry.id, entry.category])),
    );
    expect(ordered.map((item) => item.group)).toEqual(["models & providers", "startup & updates"]);
  });

  it("rejects unsafe and colliding Settings contribution ids", () => {
    const base: SettingsContribution = {
      id: "extension-doctor",
      category: "diagnostics",
      label: "Diagnostics",
      description: "Run read-only checks",
      currentValue: "open",
      open: () => {},
    };
    expect(() => validateSettingsContributions([base], new Set(["extension-doctor"]))).toThrow(
      "already registered",
    );
    const malformed = [{ ...base, id: "extension_doctor" }] as unknown as SettingsContribution[];
    expect(() => validateSettingsContributions(malformed, new Set())).toThrow("kebab-case");
  });

  it("accepts an integrations-category contribution row", () => {
    const contribution: SettingsContribution = {
      id: "extension-external-resources",
      category: "integrations",
      label: "External resources",
      description: "Import skills and MCP servers from other harnesses",
      currentValue: "open",
      open: () => {},
    };
    const contributions = validateSettingsContributions([contribution], new Set());
    expect(contributions.size).toBe(1);
    const ordered = orderSettingsWithCategories(
      [
        { id: "quiet-startup", label: "Quiet startup", currentValue: "false" },
        { id: contribution.id, label: contribution.label, currentValue: contribution.currentValue },
      ],
      new Map([...contributions.values()].map((entry) => [entry.id, entry.category])),
    );
    expect(ordered.map((item) => item.group)).toEqual(["integrations", "startup & updates"]);
  });

  it("rejects a contribution whose category is not a known Settings category", () => {
    const contribution = {
      id: "extension-nonsense",
      category: "nonsense",
      label: "Nonsense",
      description: "Not a real category",
      currentValue: "open",
      open: () => {},
    } as unknown as SettingsContribution;
    expect(() => validateSettingsContributions([contribution], new Set())).toThrow(
      "unknown category",
    );
  });
});
