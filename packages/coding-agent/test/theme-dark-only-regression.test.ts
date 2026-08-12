import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  darkCanvas,
  getAvailableThemesWithPaths,
  getThemeByName,
  loadThemeFromPath,
  setRegisteredThemes,
  setThemeInstance,
  THEME_SURFACE_ROLES,
  type ThemeColor,
  type ThemeSurface,
} from "../src/modes/interactive/theme/theme.ts";
import {
  buildThemeGalleryEntries,
  parseThemeGalleryCatalog,
  ThemeGalleryComponent,
  type ThemeGalleryCatalog,
} from "../src/modes/interactive/components/theme-gallery.ts";

const DARK_THEME_PATH = fileURLToPath(
  new URL("../src/modes/interactive/theme/dark.json", import.meta.url),
);

const PUBLIC_THEME_NAMES = [
  "ayu-mirage",
  "catppuccin-mocha",
  "dracula",
  "github-dark",
  "gruvbox-dark",
  "maple",
  "monokai",
  "nord",
  "one-dark",
  "rose-pine",
  "slate",
  "solarized-dark",
  "synthryn",
  "tokyo-night",
] as const;

type ThemeFixture = {
  name: string;
  canvas: "dark" | "light";
  vars?: Record<string, string | number>;
  colors: Record<string, string | number>;
  export?: Record<string, string | number>;
};

type ThemeFixtureChanges = {
  canvas?: "dark" | "light";
  vars?: Record<string, string | number>;
  colors?: Record<string, string | number>;
};

const PREVIEW_ROLES = [
  "muted",
  "success",
  "warning",
  "error",
  "dim",
  "accent",
  "text",
  "syntaxKeyword",
  "syntaxVariable",
  "syntaxOperator",
  "syntaxString",
  "syntaxPunctuation",
  "syntaxComment",
  "mdHeading",
  "toolDiffAdded",
  "toolDiffRemoved",
] as const satisfies readonly ThemeColor[];

const PREVIEW_COLORS: Record<(typeof PREVIEW_ROLES)[number], string> = {
  muted: "#8b9bb4",
  success: "#4ade80",
  warning: "#c4b5fd",
  error: "#fb7185",
  dim: "#64748b",
  accent: "#f472b6",
  text: "#f8fafc",
  syntaxKeyword: "#a78bfa",
  syntaxVariable: "#22d3ee",
  syntaxOperator: "#fb923c",
  syntaxString: "#bef264",
  syntaxPunctuation: "#c4b5fd",
  syntaxComment: "#94a3b8",
  mdHeading: "#e879f9",
  toolDiffAdded: "#34d399",
  toolDiffRemoved: "#f87171",
};

let tempRoot: string;

function readThemeFixture(): ThemeFixture {
  return JSON.parse(readFileSync(DARK_THEME_PATH, "utf8")) as ThemeFixture;
}

function writeThemeFixture(name: string, changes: ThemeFixtureChanges = {}): string {
  const fixture = readThemeFixture();
  fixture.name = name;
  fixture.canvas = changes.canvas ?? "dark";
  fixture.vars = { ...fixture.vars, ...changes.vars };
  fixture.colors = { ...fixture.colors, ...changes.colors };
  const themePath = join(tempRoot, `${name}.json`);
  writeFileSync(themePath, JSON.stringify(fixture));
  return themePath;
}

function invalidLightCatalog(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    themes: [
      {
        name: "ember",
        label: "Ember",
        family: "dark",
        depth: "truecolor",
        pair: null,
        accessibility: {
          backgrounds: [darkCanvas],
          contrast: "high contrast",
          colorVision: "checked",
          nonColorCues: ["theme label", "theme position"],
        },
        previewFixture: "ember-preview",
      },
      {
        name: "parchment",
        label: "Parchment",
        family: "light",
        depth: "truecolor",
        pair: "parchment",
        accessibility: {
          backgrounds: ["#ffffff"],
          contrast: "high contrast",
          colorVision: "checked",
          nonColorCues: ["theme label", "theme position"],
        },
        previewFixture: "parchment-preview",
      },
    ],
    previewFixtures: [
      { id: "ember-preview", theme: "ember" },
      { id: "parchment-preview", theme: "parchment" },
    ],
  };
}

function singleThemeCatalog(name: string): ThemeGalleryCatalog {
  return parseThemeGalleryCatalog({
    schemaVersion: 1,
    themes: [
      {
        name,
        label: "Electric",
        family: "dark",
        depth: "truecolor",
        pair: null,
        accessibility: {
          backgrounds: [darkCanvas],
          contrast: "high contrast",
          colorVision: "checked",
          nonColorCues: ["theme label", "theme position"],
        },
        previewFixture: `${name}-preview`,
      },
    ],
    previewFixtures: [{ id: `${name}-preview`, theme: name }],
  });
}

describe("dark-only theme regressions", () => {
  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "sypi-theme-regression-"));
    vi.stubEnv("SYPI_CODING_AGENT_DIR", tempRoot);
    mkdirSync(join(tempRoot, "themes"), { recursive: true });
    setRegisteredThemes([]);
    setThemeInstance(loadThemeFromPath(DARK_THEME_PATH, "truecolor"));
  });

  afterEach(() => {
    setRegisteredThemes([]);
    setThemeInstance(loadThemeFromPath(DARK_THEME_PATH, "truecolor"));
    vi.unstubAllEnvs();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("keeps shipped picker themes dark while preserving authored surfaces", () => {
    const canvases = new Set<string>();
    const fingerprints = new Set<string>();
    const availableThemes = getAvailableThemesWithPaths();
    expect(availableThemes.map(({ name }) => name)).toEqual([...PUBLIC_THEME_NAMES].toSorted());
    for (const themeInfo of availableThemes) {
      const loaded =
        themeInfo.path === undefined
          ? getThemeByName(themeInfo.name)
          : loadThemeFromPath(themeInfo.path, "truecolor");
      if (loaded === undefined) throw new Error(`theme did not load: ${themeInfo.name}`);
      const canvas = loaded.getBgAnsi("canvasBg");
      canvases.add(canvas);
      expect(loaded.getFgAnsi("text"), `${themeInfo.name}/body`).not.toBe("");
      expect(loaded.getFgAnsi("text"), `${themeInfo.name}/warning`).not.toBe(
        loaded.getFgAnsi("warning"),
      );
      fingerprints.add(
        [
          canvas,
          loaded.getBgAnsi("cardBg"),
          loaded.getFgAnsi("text"),
          loaded.getFgAnsi("accent"),
          loaded.getFgAnsi("warning"),
          loaded.getFgAnsi("success"),
          loaded.getFgAnsi("error"),
        ].join("|"),
      );
      expect(loaded.getBgAnsi("customMessageBg"), `${themeInfo.name}/transcript`).toBe(canvas);
      for (const surface of Object.keys(THEME_SURFACE_ROLES) as ThemeSurface[]) {
        expect(
          loaded.getBgAnsi(THEME_SURFACE_ROLES[surface]),
          `${themeInfo.name}/${surface}`,
        ).not.toBe("");
      }
    }
    expect(canvases.size).toBeGreaterThan(1);
    expect(fingerprints.size).toBe(availableThemes.length);
  });

  it("does not let a stale registered copy replace a shipped theme", () => {
    const stalePath = writeThemeFixture("synthryn", { colors: { accent: "#ffff00" } });
    const stale = loadThemeFromPath(stalePath, "truecolor");
    setRegisteredThemes([stale]);

    const loaded = getThemeByName("synthryn");
    if (loaded === undefined) throw new Error("synthryn theme did not load");
    expect(loaded.getFgAnsi("accent")).not.toBe(stale.getFgAnsi("accent"));
    expect(getAvailableThemesWithPaths().filter((theme) => theme.name === "synthryn")).toHaveLength(
      1,
    );
  });

  it("rejects light catalog entries and keeps gallery identities dark-only", () => {
    expect(() => parseThemeGalleryCatalog(invalidLightCatalog())).toThrow(
      /invalid theme gallery catalog|light/u,
    );

    const themes = [{ name: "ember", path: undefined }];
    const entries = buildThemeGalleryEntries(themes, singleThemeCatalog("ember"));
    expect(entries.map((entry) => entry.name)).toEqual(["ember"]);

    const gallery = new ThemeGalleryComponent({
      currentTheme: "ember",
      appearance: "dark",
      availableThemes: themes,
      catalog: singleThemeCatalog("ember"),
      onPreview: () => {},
      onSelect: () => {},
      onCancel: () => {},
    });
    expect(gallery.render(80).join("\n")).not.toContain("Parchment");
  });

  it("rejects a light canvas fixture before it can paint a light surface", () => {
    const themePath = writeThemeFixture("light-canvas", { canvas: "light" });
    expect(() => loadThemeFromPath(themePath, "truecolor")).toThrow(/canvas/u);
  });

  it("keeps vivid background tokens on their semantic surfaces", () => {
    const themePath = writeThemeFixture("electric", {
      colors: {
        selectedBg: "#ffffff",
        userMessageBg: "#ff006e",
        customMessageBg: "#00e5ff",
        toolPendingBg: "#ffd166",
        toolSuccessBg: "#06d6a0",
        toolErrorBg: "#ef476f",
      },
    });
    const loaded = loadThemeFromPath(themePath, "truecolor");
    const canvas = loaded.getBgAnsi("canvasBg");

    expect(canvas).toBe(loadThemeFromPath(DARK_THEME_PATH, "truecolor").getBgAnsi("canvasBg"));
    expect(loaded.getBgAnsi("selectedBg")).toBe("\x1b[48;2;255;255;255m");
    expect(loaded.getBgAnsi("userMessageBg")).toBe("\x1b[48;2;255;0;110m");
    expect(loaded.getBgAnsi("customMessageBg")).toBe("\x1b[48;2;0;229;255m");
    expect(loaded.getBgAnsi("toolPendingBg")).toBe("\x1b[48;2;255;209;102m");
    expect(loaded.getBgAnsi("toolSuccessBg")).toBe("\x1b[48;2;6;214;160m");
    expect(loaded.getBgAnsi("toolErrorBg")).toBe("\x1b[48;2;239;71;111m");
  });

  it("falls back to the dark canvas when custom shared surfaces are bright", () => {
    const themePath = writeThemeFixture("bright-canvas", {
      vars: { surfaceBase: "#ffffff", surfaceLift: "#00aaff" },
    });
    const loaded = loadThemeFromPath(themePath, "truecolor");
    const fallback = loadThemeFromPath(DARK_THEME_PATH, "truecolor");

    expect(loaded.getBgAnsi("canvasBg")).toBe(fallback.getBgAnsi("canvasBg"));
    expect(loaded.getBgAnsi("cardBg")).toBe(fallback.getBgAnsi("cardBg"));
  });

  it("renders the gallery preview through semantic foreground roles", () => {
    const themePath = writeThemeFixture("electric", { colors: PREVIEW_COLORS });
    const loaded = loadThemeFromPath(themePath, "truecolor");
    setRegisteredThemes([loaded]);

    const gallery = new ThemeGalleryComponent({
      currentTheme: "electric",
      availableThemes: [{ name: "electric", path: themePath }],
      catalog: singleThemeCatalog("electric"),
      onPreview: () => {},
      onSelect: () => {},
      onCancel: () => {},
    });
    const output = gallery.render(80).join("\n");

    for (const role of PREVIEW_ROLES) {
      expect(output, role).toContain(loaded.getFgAnsi(role));
    }
    expect(output).toContain(loaded.getBgAnsi("selectedBg"));
  });
});
