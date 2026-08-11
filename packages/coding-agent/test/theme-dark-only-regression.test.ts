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

type ThemeFixture = {
  name: string;
  canvas: "dark" | "light";
  vars?: Record<string, string | number>;
  colors: Record<string, string | number>;
  export?: Record<string, string | number>;
};

type ThemeFixtureChanges = {
  canvas?: "dark" | "light";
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
  warning: "#facc15",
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

  it("keeps shipped picker themes on one dark canvas", () => {
    const expectedCanvas = loadThemeFromPath(DARK_THEME_PATH, "truecolor");
    for (const themeInfo of getAvailableThemesWithPaths()) {
      const loaded =
        themeInfo.path === undefined
          ? getThemeByName(themeInfo.name)
          : loadThemeFromPath(themeInfo.path, "truecolor");
      if (loaded === undefined) throw new Error(`theme did not load: ${themeInfo.name}`);
      expect(loaded.getBgAnsi("canvasBg"), themeInfo.name).toBe(
        expectedCanvas.getBgAnsi("canvasBg"),
      );
      for (const surface of Object.keys(THEME_SURFACE_ROLES) as ThemeSurface[]) {
        expect(loaded.getBgAnsi(THEME_SURFACE_ROLES[surface]), `${themeInfo.name}/${surface}`).toBe(
          expectedCanvas.getBgAnsi("canvasBg"),
        );
      }
    }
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
      appearance: "system",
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

  it("keeps vivid background tokens behind the shared dark canvas", () => {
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
    for (const surface of Object.keys(THEME_SURFACE_ROLES) as ThemeSurface[]) {
      expect(loaded.getBgAnsi(THEME_SURFACE_ROLES[surface]), surface).toBe(canvas);
    }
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
