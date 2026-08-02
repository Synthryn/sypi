import type { SettingItem } from "@synthryn/sypi-tui";

export type SettingsCategory =
	| "profiles"
	| "appearance"
	| "interaction"
	| "models"
	| "integrations"
	| "extensions"
	| "diagnostics"
	| "advanced";

export interface SettingsDeepLink {
	readonly category: SettingsCategory;
	readonly settingId?: string;
}

const CATEGORY_ORDER: readonly SettingsCategory[] = [
	"profiles",
	"appearance",
	"interaction",
	"models",
	"integrations",
	"extensions",
	"diagnostics",
	"advanced",
];

const CATEGORY_LABELS: Readonly<Record<SettingsCategory, string>> = {
	profiles: "Profiles",
	appearance: "Appearance",
	interaction: "Interaction",
	models: "Models & providers",
	integrations: "Integrations",
	extensions: "Extensions",
	diagnostics: "Diagnostics",
	advanced: "Advanced",
};

const CATEGORY_BY_SETTING: Readonly<Record<string, SettingsCategory>> = {
	profiles: "profiles",
	appearance: "appearance",
	presentation: "appearance",
	"show-images": "appearance",
	"image-width-cells": "appearance",
	"auto-resize-images": "appearance",
	"block-images": "appearance",
	"editor-padding": "appearance",
	"output-padding": "appearance",
	"show-hardware-cursor": "interaction",
	"autocomplete-max-visible": "interaction",
	"steering-mode": "interaction",
	"follow-up-mode": "interaction",
	"hide-thinking": "interaction",
	"show-cache-miss-notices": "interaction",
	autocompact: "interaction",
	thinking: "models",
	models: "models",
	transport: "models",
	"http-idle-timeout": "models",
	usage: "integrations",
	"install-telemetry": "integrations",
	"skill-commands": "extensions",
	"tree-filter-mode": "extensions",
	"default-project-trust": "diagnostics",
	warnings: "diagnostics",
	"terminal-progress": "diagnostics",
	"collapse-changelog": "advanced",
	"quiet-startup": "advanced",
	"clear-on-shrink": "advanced",
};

const CATEGORY_ALIASES: Readonly<Record<string, SettingsCategory>> = {
	profiles: "profiles",
	profile: "profiles",
	appearance: "appearance",
	theme: "appearance",
	interaction: "interaction",
	models: "models",
	model: "models",
	provider: "models",
	integrations: "integrations",
	extensions: "extensions",
	diagnostics: "diagnostics",
	doctor: "diagnostics",
	advanced: "advanced",
};

export function settingsCategoryLabel(category: SettingsCategory): string {
	return CATEGORY_LABELS[category];
}

export function categorizeSetting(id: string): SettingsCategory {
	return CATEGORY_BY_SETTING[id] ?? "advanced";
}

/** Apply the stable category order without changing individual setting order. */
export function orderSettings(items: readonly SettingItem[]): SettingItem[] {
	return items
		.map((item, index) => ({ item, index, category: categorizeSetting(item.id) }))
		.sort((left, right) => {
			const categoryOrder = CATEGORY_ORDER.indexOf(left.category) - CATEGORY_ORDER.indexOf(right.category);
			return categoryOrder === 0 ? left.index - right.index : categoryOrder;
		})
		.map(({ item, category }) => ({
			...item,
			group: settingsCategoryLabel(category),
			searchTerms: `${settingsCategoryLabel(category)} ${item.id}`,
		}));
}

/** Resolve command-compatible category and setting paths, e.g. `appearance/theme`. */
export function resolveSettingsDeepLink(value: string | undefined): SettingsDeepLink | undefined {
	const segments = value?.trim().toLowerCase().split(/[/:]/u).filter(Boolean) ?? [];
	if (segments.length === 0) return undefined;
	const [first, second] = segments;
	if (second !== undefined && CATEGORY_ALIASES[first] !== undefined) {
		return { category: CATEGORY_ALIASES[first], settingId: second };
	}
	const category = CATEGORY_ALIASES[first];
	if (category !== undefined) return { category };
	if (CATEGORY_BY_SETTING[first] !== undefined) return { category: CATEGORY_BY_SETTING[first], settingId: first };
	return undefined;
}
