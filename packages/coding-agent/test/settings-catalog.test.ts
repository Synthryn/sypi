import { describe, expect, it } from "vitest";
import { categorizeSetting, orderSettings, resolveSettingsDeepLink } from "../src/modes/interactive/components/settings-catalog.ts";

describe("Settings catalog", () => {
	it("keeps categories stable while preserving settings inside each category", () => {
		const ordered = orderSettings([
			{ id: "quiet-startup", label: "Quiet startup", currentValue: "false" },
			{ id: "appearance", label: "Appearance", currentValue: "maple" },
			{ id: "editor-padding", label: "Editor padding", currentValue: "0" },
			{ id: "models", label: "Models", currentValue: "open" },
		]);
		expect(ordered.map((item) => item.id)).toEqual(["appearance", "editor-padding", "models", "quiet-startup"]);
		expect(ordered.map((item) => item.group)).toEqual(["Appearance", "Appearance", "Models & providers", "Advanced"]);
	});

	it("accepts category and setting deep links without treating unknown paths as a route", () => {
		expect(resolveSettingsDeepLink("appearance/theme")).toEqual({ category: "appearance", settingId: "theme" });
		expect(resolveSettingsDeepLink("provider")).toEqual({ category: "models" });
		expect(resolveSettingsDeepLink("doctor")).toEqual({ category: "diagnostics" });
		expect(resolveSettingsDeepLink("not-a-setting")).toBeUndefined();
		expect(categorizeSetting("custom-setting")).toBe("advanced");
	});
});
