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
      pair: null,
      accessibility: {
        backgrounds: ["#15121f"],
        contrast: "high contrast",
        colorVision: "checked",
        nonColorCues: ["fixture label", "fixture position"],
      },
      previewFixture: "ember-default",
    },
  ],
  previewFixtures: [{ id: "ember-default", theme: "ember" }],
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
    toolExecutionMode: "parallel",
    workingIndicator: "derived",
    showWorkingStatus: true,
    transport: "auto",
    httpIdleTimeoutMs: 30_000,
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    currentTheme: "dark",
    appearance: "dark",
    terminalTheme: "dark",
    availableThemes: ["dark"],
    hideThinkingBlock: false,
    toolOutputExpanded: false,
    showCacheMissNotices: true,
    collapseChangelog: false,
    enableInstallTelemetry: false,
    enableTelemetry: false,
    treeFilterMode: "default",
    showHardwareCursor: false,
    editorPaddingX: 0,
    composerPlaceholder: "Ask anything, edit files, run tools",
    outputPad: 0,
    autocompleteMaxVisible: 5,
    composerHistoryLimit: 100,
    quietStartup: false,
    updateCheck: true,
    showStarInvite: true,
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
    onToolExecutionModeChange: noop,
    onWorkingIndicatorChange: noop,
    onShowWorkingStatusChange: noop,
    onTransportChange: noop,
    onHttpIdleTimeoutMsChange: noop,
    onThinkingLevelChange: noop,
    onThemeChange: (theme) => themes.push(theme),
    onAppearanceChange: noop,
    onThemePreview: (theme) => previews.push(theme),
    onHideThinkingBlockChange: noop,
    onToolOutputExpandedChange: noop,
    onShowCacheMissNoticesChange: noop,
    onCollapseChangelogChange: noop,
    onEnableInstallTelemetryChange: noop,
    onEnableTelemetryChange: noop,
    onTreeFilterModeChange: noop,
    onShowHardwareCursorChange: noop,
    onEditorPaddingXChange: noop,
    onComposerPlaceholderChange: noop,
    onOutputPadChange: noop,
    onAutocompleteMaxVisibleChange: noop,
    onComposerHistoryLimitChange: noop,
    onQuietStartupChange: noop,
    onUpdateCheckChange: noop,
    onShowStarInviteChange: noop,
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
        previewFixture: "ember-default",
        source: "catalog",
      }),
      expect.objectContaining({ name: "local", family: "unknown", source: "available" }),
    ]);
    expect(searchThemeGallery(entries, "fixture position").map((entry) => entry.name)).toEqual([
      "ember",
    ]);
  });

  it("loads packaged metadata when built-in theme paths are embedded", () => {
    const entries = buildThemeGalleryEntries([{ name: "synthryn", path: undefined }]);

    expect(entries).toEqual([
      expect.objectContaining({
        name: "synthryn",
        family: "dark",
        source: "catalog",
      }),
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

    const mismatchedFixture = structuredClone(catalog);
    const firstFixture = mismatchedFixture.previewFixtures[0];
    if (firstFixture === undefined) throw new Error("catalog fixture is empty");
    firstFixture.theme = "missing";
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
    const rendered = selector.render(20, context(galleryRegions)).join("\n");
    expect(rendered).toContain("theme gallery");
    expect(rendered).toContain("shared canvas");
    expect(rendered).not.toContain("appearance: light");
  });

  it("exposes one dark canvas choice with keyboard and mouse parity", () => {
    const previews: Array<[string, string]> = [];
    const selections: Array<[string, string]> = [];
    const gallery = new ThemeGalleryComponent({
      currentTheme: "ember",
      availableThemes: [{ name: "ember", path: "/tmp/themes/ember.json" }],
      catalog,
      onPreview: (theme, appearance) => previews.push([theme, appearance]),
      onSelect: (theme, appearance) => selections.push([theme, appearance]),
      onCancel: noop,
    });

    for (const width of [20, 80, 160]) {
      const rendered = gallery.render(width).join("\n");
      expect(rendered).toContain("shared canvas");
      expect(rendered).not.toContain("appearance:");
    }
    gallery.handleInput("\r");
    expect(previews).toEqual([]);
    expect(selections).toEqual([["ember", "dark"]]);

    const pointerPreviews: Array<[string, string]> = [];
    const pointerSelections: Array<[string, string]> = [];
    const pointerGallery = new ThemeGalleryComponent({
      currentTheme: "ember",
      availableThemes: [{ name: "ember", path: "/tmp/themes/ember.json" }],
      catalog,
      onPreview: (theme, appearance) => pointerPreviews.push([theme, appearance]),
      onSelect: (theme, appearance) => pointerSelections.push([theme, appearance]),
      onCancel: noop,
    });
    const regions: RenderedRegion[] = [];
    pointerGallery.render(80, context(regions));
    const dark = regions.find((region) => region.id === "select-item-0");
    expect(dark).toBeDefined();
    dark?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(pointerPreviews).toEqual(previews);
    dark?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(pointerSelections).toEqual(selections);
  });

  it("groups dark entries by label", () => {
    const groupedCatalog = parseThemeGalleryCatalog({
      schemaVersion: 1,
      themes: [
        {
          name: "parch",
          label: "Parch",
          family: "dark",
          depth: "truecolor",
          pair: null,
          accessibility: {
            backgrounds: ["#15121f"],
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
          pair: null,
          accessibility: {
            backgrounds: ["#000000"],
            contrast: "high contrast",
            colorVision: "checked",
            nonColorCues: ["theme name"],
          },
          previewFixture: "pair-preview",
        },
      ],
      previewFixtures: [
        { id: "parch-preview", theme: "parch" },
        { id: "night-preview", theme: "night" },
        { id: "pair-preview", theme: "pair" },
      ],
    });
    const entries = buildThemeGalleryEntries(
      [
        { name: "parch", path: undefined },
        { name: "night", path: undefined },
        { name: "pair", path: undefined },
      ],
      groupedCatalog,
    );
    expect(entries.map((entry) => entry.name)).toEqual(["night", "pair", "parch"]);
    expect(entries.map((entry) => entry.family)).toEqual(["dark", "dark", "dark"]);
  });

  it("shows the empty state instead of stale facts for a zero-match query", () => {
    const gallery = new ThemeGalleryComponent({
      currentTheme: "ember",
      availableThemes: [{ name: "ember", path: "/tmp/themes/ember.json" }],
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
