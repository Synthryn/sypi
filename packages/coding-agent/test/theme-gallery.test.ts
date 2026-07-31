import { beforeEach, describe, expect, it } from "vitest";
import type { RenderContext, RenderedRegion } from "@synthryn/sypi-tui";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import {
	buildThemeGalleryEntries,
	parseThemeGalleryCatalog,
	searchThemeGallery,
	ThemeGalleryComponent,
} from "../src/modes/interactive/components/theme-gallery.ts";

const catalog = parseThemeGalleryCatalog({
	schemaVersion: 1,
	themes: [
		{
			name: "ember",
			label: "Ember",
			family: "dark",
			depth: "truecolor",
			pair: "ember-light",
			accessibility: {
				backgrounds: ["#000000"],
				contrast: "high contrast",
				colorVision: "checked",
				nonColorCues: ["fixture label", "fixture position"],
			},
			previewFixture: "ember-default",
		},
		{
			name: "ember-light",
			label: "Ember Light",
			family: "light",
			depth: "truecolor",
			pair: "ember",
			accessibility: {
				backgrounds: ["#ffffff"],
				contrast: "high contrast",
				colorVision: "checked",
				nonColorCues: ["fixture label"],
			},
			previewFixture: "ember-light-default",
		},
	],
	previewFixtures: [
		{ id: "ember-default", theme: "ember" },
		{ id: "ember-light-default", theme: "ember-light" },
	],
});

function context(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
	return {
		publish: (region) =>
			regions.push({ ...region, row: row + region.row, column: column + region.column }),
		offset: (rows, columns = 0) => context(regions, row + rows, column + columns),
	};
}

describe("theme gallery", () => {
	beforeEach(() => {
		initTheme("dark");
	});

	it("joins catalog metadata only to themes reachable in the active registry", () => {
		const entries = buildThemeGalleryEntries(
			[
				{ name: "ember", path: "/tmp/themes/ember.json" },
				{ name: "local", path: undefined },
			],
			catalog,
		);

		expect(entries).toEqual([
			expect.objectContaining({
				name: "ember",
				family: "dark",
				depth: "truecolor",
				pair: "ember-light",
				previewFixture: "ember-default",
				source: "catalog",
			}),
			expect.objectContaining({ name: "local", family: "unknown", source: "available" }),
		]);
		expect(searchThemeGallery(entries, "fixture position").map((entry) => entry.name)).toEqual([
			"ember",
		]);
	});

	it("rejects malformed or internally inconsistent pack metadata", () => {
		expect(() =>
			parseThemeGalleryCatalog({ schemaVersion: 1, themes: [], previewFixtures: [] }),
		).not.toThrow();
		expect(() =>
			parseThemeGalleryCatalog({
				schemaVersion: 1,
				themes: [
					{
						name: "missing",
						label: "Missing",
						family: "dark",
						depth: "16color",
						pair: null,
						accessibility: {
							backgrounds: [],
							contrast: "unknown",
							colorVision: "unknown",
							nonColorCues: [],
						},
						previewFixture: "absent",
					},
				],
				previewFixtures: [],
			}),
		).toThrow("invalid theme gallery catalog");
	});

	it("searches, previews with keyboard and pointer, then restores exactly once on cancel", () => {
		const previews: string[] = [];
		const selections: string[] = [];
		let cancels = 0;
		const gallery = new ThemeGalleryComponent({
			currentTheme: "local",
			availableThemes: [
				{ name: "ember", path: "/tmp/themes/ember.json" },
				{ name: "ember-light", path: "/tmp/themes/ember-light.json" },
				{ name: "local", path: undefined },
			],
			catalog,
			presentation: {
				glyphs: "portable",
				colorDepth: "16color",
				motion: "reduced",
				contrast: "high",
				colorVision: "deuteranopia",
			},
			onPreview: (name) => previews.push(name),
			onSelect: (name) => selections.push(name),
			onCancel: () => {
				cancels += 1;
			},
		});

		gallery.inputLayer.handleInput({ type: "key", data: "p" });
		gallery.inputLayer.handleInput({ type: "key", data: "o" });
		gallery.inputLayer.handleInput({ type: "key", data: "s" });
		gallery.inputLayer.handleInput({ type: "key", data: "i" });
		expect(gallery.getQuery()).toBe("posi");
		expect(previews).toEqual(["ember"]);

		const regions: RenderedRegion[] = [];
		const lines = gallery.render(20, context(regions));
		expect(lines.join("\n")).toContain("profile 16color high");
		const item = regions.find((region) => region.id === "select-item-0");
		expect(item).toBeDefined();
		item?.handlePointer({ kind: "activate", column: 0, row: 0 });
		expect(selections).toEqual(["ember"]);

		const reversible = new ThemeGalleryComponent({
			currentTheme: "local",
			availableThemes: [
				{ name: "ember", path: "/tmp/themes/ember.json" },
				{ name: "local", path: undefined },
			],
			catalog,
			onPreview: (name) => previews.push(name),
			onSelect: (name) => selections.push(name),
			onCancel: () => {
				cancels += 1;
			},
		});
		reversible.setQuery("fixture position");
		reversible.cancelClaim.settle({ kind: "keyboard", data: "\u001b" });
		reversible.cancelClaim.settle({ kind: "keyboard", data: "\u001b" });
		expect(previews).toEqual(["ember", "ember", "local"]);
		expect(cancels).toBe(1);
	});
});
