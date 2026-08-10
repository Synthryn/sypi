import { describe, expect, it } from "vitest";
import {
  categorizeSetting,
  orderSettingsWithCategories,
  resolveSettingsDeepLink,
} from "../src/modes/interactive/components/settings-catalog.ts";
import {
  validateSettingsContributions,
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
      "theme",
      "editor-padding",
      "models",
      "quiet-startup",
    ]);
    expect(ordered.map((item) => item.group)).toEqual([
      "appearance",
      "appearance",
      "models & providers",
      "advanced",
    ]);
  });

  it("accepts category and setting deep links without treating unknown paths as a route", () => {
    expect(resolveSettingsDeepLink("appearance/theme")).toEqual({
      category: "appearance",
      settingId: "theme",
    });
    expect(resolveSettingsDeepLink("provider")).toEqual({ category: "models" });
    expect(resolveSettingsDeepLink("doctor")).toEqual({ category: "diagnostics" });
    expect(resolveSettingsDeepLink("not-a-setting")).toBeUndefined();
    expect(categorizeSetting("custom-setting")).toBe("advanced");
  });

  it("categorizes update-check as an interaction setting", () => {
    expect(categorizeSetting("update-check")).toBe("interaction");
  });

  it("categorizes dynamic permission rows under permissions, not advanced", () => {
    expect(categorizeSetting("permission-ruleset-home")).toBe("permissions");
    expect(categorizeSetting("permission-ruleset-work")).toBe("permissions");
    expect(categorizeSetting("permission-add-rule")).toBe("permissions");
    expect(categorizeSetting("custom-setting")).toBe("advanced");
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
    expect(ordered.map((item) => item.group)).toEqual(["models & providers", "advanced"]);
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
    expect(ordered.map((item) => item.group)).toEqual(["integrations", "advanced"]);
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
