import { beforeEach, describe, expect, it } from "vitest";
import type { RenderContext, RenderedRegion } from "@synthryn/sypi-tui";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import {
  buildThemeGalleryEntries,
  parseThemeGalleryCatalog,
  searchThemeGallery,
  ThemeGalleryComponent,
} from "../src/modes/interactive/components/theme-gallery.ts";
import {
  SettingsSelectorComponent,
  type SettingsCallbacks,
  type SettingsConfig,
} from "../src/modes/interactive/components/settings-selector.ts";
import { settingsCategories } from "../src/modes/interactive/components/settings-catalog.ts";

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
const noop = (): void => {};

function context(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region) =>
      regions.push({ ...region, row: row + region.row, column: column + region.column }),
    offset: (rows, columns = 0) => context(regions, row + rows, column + columns),
  };
}

function settingsConfig(): SettingsConfig {
  return {
    autoCompact: false,
    showImages: false,
    imageWidthCells: 60,
    autoResizeImages: true,
    blockImages: false,
    enableSkillCommands: true,
    steeringMode: "all",
    followUpMode: "all",
    workingIndicator: "derived",
    transport: "auto",
    httpIdleTimeoutMs: 30_000,
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    currentTheme: "dark",
    appearance: "system",
    terminalTheme: "dark",
    availableThemes: ["dark", "light"],
    hideThinkingBlock: false,
    showCacheMissNotices: true,
    collapseChangelog: false,
    enableInstallTelemetry: false,
    treeFilterMode: "default",
    showHardwareCursor: false,
    editorPaddingX: 0,
    outputPad: 0,
    autocompleteMaxVisible: 5,
    quietStartup: false,
    updateCheck: true,
    defaultProjectTrust: "ask",
    clearOnShrink: false,
    showTerminalProgress: true,
    warnings: {},
    doubleEscapeAction: "tree",
    enableAnalytics: false,
    retry: {
      enabled: true,
      maxRetries: 3,
      baseDelayMs: 2000,
      providerMaxRetryDelayMs: 60000,
    },
    externalEditorCommand: "nano",
    shell: {},
    codeBlockIndent: "  ",
    thinkingBudgets: {},
    branchSummary: { reserveTokens: 16384, skipPrompt: false },
    compactionTokens: { reserveTokens: 16384, keepRecentTokens: 20000 },
  };
}

function settingsCallbacks(previews: string[], themes: string[]): SettingsCallbacks {
  return {
    onProfilesOpen: noop,
    onResetOnboarding: noop,
    onResetToDefaults: noop,
    onAutoCompactChange: noop,
    onShowImagesChange: noop,
    onImageWidthCellsChange: noop,
    onAutoResizeImagesChange: noop,
    onBlockImagesChange: noop,
    onEnableSkillCommandsChange: noop,
    onSteeringModeChange: noop,
    onFollowUpModeChange: noop,
    onWorkingIndicatorChange: noop,
    onTransportChange: noop,
    onHttpIdleTimeoutMsChange: noop,
    onThinkingLevelChange: noop,
    onThemeChange: (theme) => themes.push(theme),
    onAppearanceChange: noop,
    onThemePreview: (theme) => previews.push(theme),
    onHideThinkingBlockChange: noop,
    onShowCacheMissNoticesChange: noop,
    onCollapseChangelogChange: noop,
    onEnableInstallTelemetryChange: noop,
    onTreeFilterModeChange: noop,
    onShowHardwareCursorChange: noop,
    onEditorPaddingXChange: noop,
    onOutputPadChange: noop,
    onAutocompleteMaxVisibleChange: noop,
    onQuietStartupChange: noop,
    onUpdateCheckChange: noop,
    onDefaultProjectTrustChange: noop,
    onClearOnShrinkChange: noop,
    onShowTerminalProgressChange: noop,
    onWarningsChange: noop,
    onDoubleEscapeActionChange: noop,
    onEnableAnalyticsChange: noop,
    onRetryChange: noop,
    onHttpProxyChange: noop,
    onWebSocketConnectTimeoutMsChange: noop,
    onExternalEditorChange: noop,
    onShellChange: noop,
    onSessionDirChange: noop,
    onCodeBlockIndentChange: noop,
    onThinkingBudgetsChange: noop,
    onBranchSummaryChange: noop,
    onCompactionTokensChange: noop,
    onCancel: noop,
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
    const invalidAccessibility = structuredClone(catalog);
    const firstAccessibilityTheme = invalidAccessibility.themes[0];
    if (firstAccessibilityTheme === undefined) throw new Error("catalog fixture is empty");
    firstAccessibilityTheme.accessibility.backgrounds = [];
    expect(() => parseThemeGalleryCatalog(invalidAccessibility)).toThrow(
      "invalid theme gallery catalog",
    );

    const invalidPair = structuredClone(catalog);
    const firstPairTheme = invalidPair.themes[0];
    if (firstPairTheme === undefined) throw new Error("catalog fixture is empty");
    firstPairTheme.pair = "ember";
    expect(() => parseThemeGalleryCatalog(invalidPair)).toThrow("invalid theme gallery catalog");

    const mismatchedFixture = structuredClone(catalog);
    const firstFixture = mismatchedFixture.previewFixtures[0];
    if (firstFixture === undefined) throw new Error("catalog fixture is empty");
    firstFixture.theme = "ember-light";
    expect(() => parseThemeGalleryCatalog(mismatchedFixture)).toThrow(
      "invalid theme gallery catalog",
    );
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
        font: "portable",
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
    expect(lines.join("\n")).toContain("high contrast");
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

  it("mounts one identity per theme in shipped settings", () => {
    const previews: string[] = [];
    const themes: string[] = [];
    const selector = new SettingsSelectorComponent(
      settingsConfig(),
      settingsCallbacks(previews, themes),
    );
    // Walk the sidebar to the appearance category by index (the category
    // order is approved product state, not a key-press assumption).
    const categories = settingsCategories();
    const start = categories.indexOf("profiles");
    const target = categories.indexOf("appearance");
    for (let index = start; index < target; index += 1) selector.handleInput("\u001b[B");
    selector.handleInput("\r");
    for (const character of "appearance") selector.handleInput(character);
    selector.handleInput("\r");

    const galleryRegions: RenderedRegion[] = [];
    expect(selector.render(20, context(galleryRegions)).join("\n")).toContain("theme gallery");
    const firstTheme = galleryRegions.find((region) => region.id === "select-item-0");
    expect(firstTheme).toBeDefined();
    firstTheme?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(themes).toEqual(["dark"]);
    expect(previews).toEqual(["dark"]);
  });

  it("stages whole-interface appearance with keyboard and mouse parity", () => {
    const previews: Array<[string, string]> = [];
    const selections: Array<[string, string]> = [];
    const gallery = new ThemeGalleryComponent({
      currentTheme: "ember",
      appearance: "system",
      availableThemes: [
        { name: "ember", path: "/tmp/themes/ember.json" },
        { name: "ember-light", path: "/tmp/themes/ember-light.json" },
      ],
      catalog,
      onPreview: (theme, appearance) => previews.push([theme, appearance]),
      onSelect: (theme, appearance) => selections.push([theme, appearance]),
      onCancel: noop,
    });

    for (const width of [20, 80, 160]) {
      expect(gallery.render(width).join("\n")).toContain("appearance");
    }
    gallery.handleInput("\u001b[A");
    gallery.handleInput("\r");
    expect(previews).toEqual([["ember", "light"]]);
    expect(selections).toEqual([["ember", "light"]]);

    const pointerPreviews: Array<[string, string]> = [];
    const pointerSelections: Array<[string, string]> = [];
    const pointerGallery = new ThemeGalleryComponent({
      currentTheme: "ember",
      appearance: "system",
      availableThemes: [
        { name: "ember", path: "/tmp/themes/ember.json" },
        { name: "ember-light", path: "/tmp/themes/ember-light.json" },
      ],
      catalog,
      onPreview: (theme, appearance) => pointerPreviews.push([theme, appearance]),
      onSelect: (theme, appearance) => pointerSelections.push([theme, appearance]),
      onCancel: noop,
    });
    const regions: RenderedRegion[] = [];
    pointerGallery.render(80, context(regions));
    const light = regions.find((region) => region.id === "select-item-2");
    expect(light).toBeDefined();
    light?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(pointerPreviews).toEqual(previews);
    light?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(pointerSelections).toEqual(selections);
  });

  it("groups entries by appearance family, then label within the group", () => {
    const groupedCatalog = parseThemeGalleryCatalog({
      schemaVersion: 1,
      themes: [
        {
          name: "parch",
          label: "Parch",
          family: "light",
          depth: "truecolor",
          pair: null,
          accessibility: {
            backgrounds: ["#ffffff"],
            contrast: "high contrast",
            colorVision: "checked",
            nonColorCues: ["theme name"],
          },
          previewFixture: "parch-preview",
        },
        {
          name: "night",
          label: "Night",
          family: "dark",
          depth: "truecolor",
          pair: null,
          accessibility: {
            backgrounds: ["#000000"],
            contrast: "high contrast",
            colorVision: "checked",
            nonColorCues: ["theme name"],
          },
          previewFixture: "night-preview",
        },
        {
          name: "pair",
          label: "Pair",
          family: "dark",
          depth: "truecolor",
          pair: "pair-light",
          accessibility: {
            backgrounds: ["#000000"],
            contrast: "high contrast",
            colorVision: "checked",
            nonColorCues: ["theme name"],
          },
          previewFixture: "pair-preview",
        },
        {
          name: "pair-light",
          label: "Pair Light",
          family: "light",
          depth: "truecolor",
          pair: "pair",
          accessibility: {
            backgrounds: ["#ffffff"],
            contrast: "high contrast",
            colorVision: "checked",
            nonColorCues: ["theme name"],
          },
          previewFixture: "pair-light-preview",
        },
      ],
      previewFixtures: [
        { id: "parch-preview", theme: "parch" },
        { id: "night-preview", theme: "night" },
        { id: "pair-preview", theme: "pair" },
        { id: "pair-light-preview", theme: "pair-light" },
      ],
    });
    const entries = buildThemeGalleryEntries(
      [
        { name: "parch", path: undefined },
        { name: "night", path: undefined },
        { name: "pair", path: undefined },
        { name: "pair-light", path: undefined },
      ],
      groupedCatalog,
    );
    expect(entries.map((entry) => entry.name)).toEqual(["pair", "night", "parch"]);
    expect(entries.map((entry) => entry.family)).toEqual(["neutral", "dark", "light"]);
  });

  it("shows the empty state instead of stale facts for a zero-match query", () => {
    const gallery = new ThemeGalleryComponent({
      currentTheme: "ember",
      availableThemes: [
        { name: "ember", path: "/tmp/themes/ember.json" },
        { name: "ember-light", path: "/tmp/themes/ember-light.json" },
      ],
      catalog,
      onPreview: noop,
      onSelect: noop,
      onCancel: noop,
    });

    gallery.setQuery("zzqx-no-such-theme");

    const output = gallery.render(80).join("\n");
    expect(output).toContain("no themes match search");
    expect(output).not.toContain("Ember");
    expect(output).not.toContain("██");
  });

  it("renders a palette sample for a resolvable theme, skipped at narrow widths", () => {
    const gallery = new ThemeGalleryComponent({
      currentTheme: "synthryn",
      onPreview: noop,
      onSelect: noop,
      onCancel: noop,
    });
    expect(gallery.render(20).join("\n")).not.toContain("preview");
    const wide = gallery.render(80).join("\n");
    expect(wide).toContain("preview");
    expect(wide).toContain("Aa");
    expect(wide).toContain("const");
    expect(wide).toContain("synthryn");
  });

  it("opens Profiles as navigation without mutating a global setting", () => {
    let opened = 0;
    const callbacks = settingsCallbacks([], []);
    callbacks.onProfilesOpen = () => {
      opened += 1;
    };
    const selector = new SettingsSelectorComponent(settingsConfig(), callbacks);

    selector.handleInput("\r");
    selector.handleInput("\r");

    expect(opened).toBe(1);
  });
});
