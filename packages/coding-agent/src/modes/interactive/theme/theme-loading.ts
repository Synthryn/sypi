import * as fs from "node:fs";
import * as path from "node:path";
import { getCapabilities } from "@synthryn/sypi-tui";
import { getCustomThemesDir, getThemesDir } from "../../../config.ts";
import type { AppearanceMode } from "../../../core/appearance.ts";
import {
  darkCanvas,
  lightCanvas,
  resolveThemeColors,
  withThemeColorFallbacks,
  type ColorMode,
  type ThemeBg,
  type ThemeColor,
} from "./theme-palette.ts";
import { Theme, type ThemeJson, validateThemeJson } from "./theme-model.ts";

export const DEFAULT_THEME = "synthryn";

let BUILTIN_THEMES: Record<string, ThemeJson> | undefined;
let BUILTIN_THEMES_ARE_EMBEDDED = false;

function getBuiltinThemes(): Record<string, ThemeJson> {
  if (!BUILTIN_THEMES) {
    // Direct process.env dot-notation reads are load-bearing: Bun --compile
    // bakes env values only for direct reads, so the compiled binary carries
    // the themes without sibling files. Each read casts inline - a local
    // alias would hide the access from the bundler.
    const embeddedThemes = getEmbeddedBuiltinThemes(
      (process.env as NodeJS.ProcessEnv & { SYPI_BUILD_THEMES?: string }).SYPI_BUILD_THEMES,
      (process.env as NodeJS.ProcessEnv & { SYPI_BUILD_DARK_THEME?: string }).SYPI_BUILD_DARK_THEME,
      (process.env as NodeJS.ProcessEnv & { SYPI_BUILD_LIGHT_THEME?: string })
        .SYPI_BUILD_LIGHT_THEME,
    );
    if (embeddedThemes) {
      BUILTIN_THEMES = embeddedThemes;
      BUILTIN_THEMES_ARE_EMBEDDED = true;
    } else {
      const themesDir = getThemesDir();
      BUILTIN_THEMES = Object.fromEntries(
        fs
          .readdirSync(themesDir)
          .filter((file) => file.endsWith(".json") && file !== "theme-schema.json")
          .toSorted()
          .map((file: string) => {
            const themePath = path.join(themesDir, file);
            const themeJson = parseThemeJsonContent(themePath, fs.readFileSync(themePath, "utf-8"));
            return [themeJson.name, themeJson];
          }),
      );
    }
  }
  return BUILTIN_THEMES;
}

export function getBuiltinThemeNames(): string[] {
  return Object.keys(getBuiltinThemes());
}

export function isBuiltinTheme(name: string): boolean {
  return getBuiltinThemes()[name] !== undefined;
}

function getEmbeddedBuiltinThemes(
  embeddedThemes: string | undefined,
  embeddedDark: string | undefined,
  embeddedLight: string | undefined,
): Record<string, ThemeJson> | undefined {
  if (embeddedThemes !== undefined) {
    try {
      const parsed: unknown = JSON.parse(embeddedThemes);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return undefined;
      }
      const themes = Object.entries(parsed).map(([name, value]) => {
        const themeJson = parseThemeJson(`embedded theme ${name}`, value);
        if (themeJson.name !== name) {
          throw new Error(
            `Embedded theme key "${name}" does not match its name "${themeJson.name}"`,
          );
        }
        return [name, themeJson] as const;
      });
      return themes.length === 0 ? undefined : Object.fromEntries(themes);
    } catch {
      return undefined;
    }
  }
  if (embeddedDark === undefined || embeddedLight === undefined) {
    return undefined;
  }

  try {
    return {
      dark: parseThemeJsonContent("embedded dark theme", embeddedDark),
      light: parseThemeJsonContent("embedded light theme", embeddedLight),
    };
  } catch {
    return undefined;
  }
}

export function getAvailableThemes(
  registeredThemes: ReadonlyMap<string, Theme> = new Map(),
): string[] {
  return getAvailableThemesWithPaths(registeredThemes).map(({ name }) => name);
}

export interface ThemeInfo {
  name: string;
  path: string | undefined;
}

export function getAvailableThemesWithPaths(
  registeredThemes: ReadonlyMap<string, Theme> = new Map(),
): ThemeInfo[] {
  const themesDir = getThemesDir();
  const result: ThemeInfo[] = [];
  const seen = new Set<string>();
  const addTheme = (themeInfo: ThemeInfo) => {
    if (seen.has(themeInfo.name)) {
      return;
    }
    seen.add(themeInfo.name);
    result.push(themeInfo);
  };

  // Built-in themes
  const builtinThemes = getBuiltinThemes();
  for (const name of Object.keys(builtinThemes)) {
    addTheme({
      name,
      path: BUILTIN_THEMES_ARE_EMBEDDED ? undefined : path.join(themesDir, `${name}.json`),
    });
  }

  // Custom themes
  for (const themeInfo of getCustomThemeInfos()) {
    addTheme(themeInfo);
  }

  for (const [name, theme] of registeredThemes.entries()) {
    addTheme({ name, path: theme.sourcePath });
  }

  return result.toSorted((a, b) => a.name.localeCompare(b.name));
}

function getCustomThemeInfos(): ThemeInfo[] {
  const customThemesDir = getCustomThemesDir();
  const result: ThemeInfo[] = [];
  if (!fs.existsSync(customThemesDir)) {
    return result;
  }

  for (const file of fs.readdirSync(customThemesDir)) {
    if (!file.endsWith(".json")) {
      continue;
    }
    const themePath = path.join(customThemesDir, file);
    try {
      const customTheme = loadThemeFromPath(themePath);
      if (customTheme.name) {
        result.push({ name: customTheme.name, path: themePath });
      }
    } catch {
      // Invalid themes are ignored here; the resource loader reports them
      // during normal startup/reload.
    }
  }
  return result;
}

/**
 * The custom theme file backing `name`, refused when the name does not stay a
 * direct child of the themes directory. Theme names arrive from settings,
 * profiles and CLI arguments, so joining one in unchecked (`../../id_rsa` and
 * friends) turns a theme lookup into an arbitrary .json read.
 */
export function resolveCustomThemePath(name: string): string {
  const customThemesDir = path.resolve(getCustomThemesDir());
  const themePath = path.resolve(customThemesDir, `${name}.json`);
  if (path.dirname(themePath) !== customThemesDir) {
    throw new Error(`Invalid theme name "${name}": theme names cannot address a path`);
  }
  return themePath;
}

export function assertThemeNameIsValid(name: string): void {
  if (name.includes("/")) {
    throw new Error(
      `Invalid theme name "${name}": theme names cannot contain "/" because it is reserved for automatic light/dark theme settings.`,
    );
  }
}

function parseThemeJson(label: string, json: unknown): ThemeJson {
  if (typeof json === "object" && json !== null && !Array.isArray(json) && !("canvas" in json)) {
    throw new Error(
      `Invalid theme "${label}": add "canvas": "dark" or "light" to normalize every surface to its family canvas.`,
    );
  }
  if (!validateThemeJson.Check(json)) {
    const errors = Array.from(validateThemeJson.Errors(json));
    const missingColors = new Set<string>();
    const otherErrors: string[] = [];

    for (const error of errors) {
      if (error.keyword === "required" && error.instancePath === "/colors") {
        const requiredProperties = (error.params as { requiredProperties?: string[] })
          .requiredProperties;
        for (const requiredProperty of requiredProperties ?? []) {
          missingColors.add(requiredProperty);
        }
        continue;
      }

      const errorPath = error.instancePath || "/";
      otherErrors.push(`  - ${errorPath}: ${error.message}`);
    }

    let errorMessage = `Invalid theme "${label}":\n`;
    if (missingColors.size > 0) {
      errorMessage += "\nMissing required color tokens:\n";
      errorMessage += Array.from(missingColors)
        .toSorted()
        .map((color) => `  - ${color}`)
        .join("\n");
      errorMessage += '\n\nPlease add these colors to your theme\'s "colors" object.';
      errorMessage += "\nSee the built-in themes (dark.json, light.json) for reference values.";
    }
    if (otherErrors.length > 0) {
      errorMessage += `\n\nOther errors:\n${otherErrors.join("\n")}`;
    }

    throw new Error(errorMessage);
  }

  const themeJson = json as ThemeJson;
  assertThemeNameIsValid(themeJson.name);
  // JSON Schema can distinguish a string from an index, but variable names are
  // intentionally open-ended. Resolve every reference while reporting the
  // source theme, so broken custom themes fail at load rather than later while
  // rendering or exporting a session.
  try {
    resolveThemeColors(withThemeColorFallbacks(themeJson.colors), themeJson.vars);
    if (themeJson.export !== undefined) {
      resolveThemeColors(themeJson.export, themeJson.vars);
    }
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid theme "${label}": ${detail}`, { cause: error });
  }
  return themeJson;
}

function parseThemeJsonContent(label: string, content: string): ThemeJson {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch (error: unknown) {
    throw new Error(
      `Failed to parse theme ${label}: ${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
      },
    );
  }
  return parseThemeJson(label, json);
}

export function loadThemeJson(
  name: string,
  registeredThemes: ReadonlyMap<string, Theme> = new Map(),
): ThemeJson {
  const builtinThemes = getBuiltinThemes();
  const builtinTheme = builtinThemes[name];
  if (builtinTheme !== undefined) {
    return builtinTheme;
  }
  const registeredTheme = registeredThemes.get(name);
  if (registeredTheme?.sourcePath) {
    const content = fs.readFileSync(registeredTheme.sourcePath, "utf-8");
    return parseThemeJsonContent(registeredTheme.sourcePath, content);
  }
  if (registeredTheme) {
    throw new Error(`Theme "${name}" does not have a source path for export`);
  }
  const themePath = resolveCustomThemePath(name);
  if (!fs.existsSync(themePath)) {
    throw new Error(`Theme not found: ${name}`);
  }
  const content = fs.readFileSync(themePath, "utf-8");
  return parseThemeJsonContent(name, content);
}

function createTheme(themeJson: ThemeJson, mode?: ColorMode, sourcePath?: string): Theme {
  const colorMode =
    mode ??
    (process.env["NO_COLOR"]
      ? "none"
      : getCapabilities().trueColor
        ? "truecolor"
        : (process.env["TERM"] ?? "").includes("256color")
          ? "256color"
          : "16color");
  const resolvedColors = resolveThemeColors(
    withThemeColorFallbacks(themeJson.colors),
    themeJson.vars,
  );
  const fgColors: Record<ThemeColor, string | number> = {} as Record<ThemeColor, string | number>;
  const bgColors: Record<ThemeBg, string | number> = {} as Record<ThemeBg, string | number>;
  const terminalBackground = themeJson.canvas === "dark" ? darkCanvas : lightCanvas;
  const bgColorKeys: Set<string> = new Set([
    "selectedBg",
    "userMessageBg",
    "customMessageBg",
    "toolPendingBg",
    "toolSuccessBg",
    "toolErrorBg",
  ]);
  for (const [key, value] of Object.entries(resolvedColors)) {
    if (bgColorKeys.has(key)) {
      bgColors[key as ThemeBg] = terminalBackground;
    } else {
      fgColors[key as ThemeColor] = value;
    }
  }
  bgColors.canvasBg = terminalBackground;
  bgColors.transcriptBg = terminalBackground;
  bgColors.panelBg = terminalBackground;
  bgColors.composerBg = terminalBackground;
  bgColors.footerBg = terminalBackground;
  bgColors.inputBg = terminalBackground;
  bgColors.cardBg = terminalBackground;
  return new Theme(fgColors, bgColors, colorMode, {
    name: themeJson.name,
    sourcePath,
  });
}

export function loadThemeFromPath(themePath: string, mode?: ColorMode): Theme {
  const content = fs.readFileSync(themePath, "utf-8");
  const themeJson = parseThemeJsonContent(themePath, content);
  return createTheme(themeJson, mode, themePath);
}

export function loadTheme(
  name: string,
  mode?: ColorMode,
  registeredThemes: ReadonlyMap<string, Theme> = new Map(),
): Theme {
  const registeredTheme = registeredThemes.get(name);
  if (registeredTheme) {
    return registeredTheme;
  }
  const themeJson = loadThemeJson(name, registeredThemes);
  return createTheme(themeJson, mode);
}

/**
 * Owned SyPi slugs culled as palette-identical duplicates (see
 * extensions/sypi-theme/recipes.ts). A profile pinning one still resolves to
 * the kept twin's palette instead of falling back to automatic selection.
 */
const CULLED_THEME_ALIASES: Readonly<Record<string, string>> = {
  "sypi-aerolith": "sypi-axis",
  "sypi-bracken": "sypi-boreal",
  "sypi-caesura": "sypi-cinder",
  "sypi-dovetail": "sypi-drift",
  "sypi-echelon": "sypi-emberline",
  "sypi-firn": "sypi-fathom",
  "sypi-gloam": "sypi-grove",
  "sypi-horizon": "sypi-halcyon",
  "sypi-isobar": "sypi-ion",
  "sypi-kestrel": "sypi-juniper",
  "sypi-lattice": "sypi-keystone",
  "sypi-morrow": "sypi-lumen",
  "sypi-nacre": "sypi-meridian",
  "sypi-orbital": "sypi-northstar",
  "sypi-palisade": "sypi-ochre",
  "sypi-quiver": "sypi-prairie",
  "sypi-radial": "sypi-quartz",
  "sypi-serein": "sypi-ripple",
  "sypi-traverse": "sypi-solstice",
  "sypi-tide": "slate",
};

export function getThemeByName(
  name: string,
  registeredThemes: ReadonlyMap<string, Theme> = new Map(),
): Theme | undefined {
  try {
    return loadTheme(name, undefined, registeredThemes);
  } catch {
    const alias = CULLED_THEME_ALIASES[baseIdentity(name)];
    if (alias === undefined) return undefined;
    try {
      // The dark twin stands in for the existence check; appearance
      // resolution maps to the twin's own light file when needed.
      return loadTheme(alias, undefined, registeredThemes);
    } catch {
      return undefined;
    }
  }
}

export type TerminalTheme = "dark" | "light";

function withoutCapabilitySuffix(name: string): string {
  return name.replace(/-(?:16|256)$/u, "");
}

/** Family/depth collapse without alias mapping — the key for culled-slug lookup. */
function baseIdentity(themeName: string): string {
  const name = withoutCapabilitySuffix(themeName);
  if (name === "light") return "dark";
  if (name.endsWith("-light-contrast")) {
    return `${name.slice(0, -"-light-contrast".length)}-contrast`;
  }
  return name.endsWith("-light") ? name.slice(0, -"-light".length) : name;
}

/** Collapse family and terminal-depth variants into one user-visible identity. */
export function themeIdentityName(themeName: string): string {
  return CULLED_THEME_ALIASES[baseIdentity(themeName)] ?? baseIdentity(themeName);
}

/** Resolve one identity to its light/dark file; color depth is quantized later by Theme. */
export function resolveThemeAppearance(
  identity: string,
  appearance: AppearanceMode,
  terminalTheme: TerminalTheme,
  availableThemes: readonly string[] = getAvailableThemes(),
): string | undefined {
  const family = appearance === "system" ? terminalTheme : appearance;
  const canonical = themeIdentityName(identity);
  const lightName =
    canonical === "dark"
      ? "light"
      : canonical.endsWith("-contrast")
        ? `${canonical.slice(0, -"-contrast".length)}-light-contrast`
        : `${canonical}-light`;
  const preferred = family === "light" ? lightName : canonical;
  if (availableThemes.includes(preferred)) return preferred;
  if (availableThemes.includes(canonical)) return canonical;
  if (availableThemes.includes(lightName)) return lightName;
  return undefined;
}

export function parseAutoThemeSetting(
  themeSetting: string | undefined,
): { lightTheme: string; darkTheme: string } | undefined {
  if (!themeSetting) return undefined;
  const slashIndex = themeSetting.indexOf("/");
  if (slashIndex === -1 || themeSetting.indexOf("/", slashIndex + 1) !== -1) {
    return undefined;
  }

  const lightTheme = themeSetting.slice(0, slashIndex).trim();
  const darkTheme = themeSetting.slice(slashIndex + 1).trim();
  if (!lightTheme || !darkTheme) {
    return undefined;
  }
  return { lightTheme, darkTheme };
}

export function resolveThemeSetting(
  themeSetting: string | undefined,
  terminalTheme: TerminalTheme,
): string | undefined {
  const autoTheme = parseAutoThemeSetting(themeSetting);
  if (autoTheme) {
    return terminalTheme === "light" ? autoTheme.lightTheme : autoTheme.darkTheme;
  }
  if (themeSetting?.includes("/")) return undefined;
  if (typeof themeSetting === "string") return themeSetting;
  return undefined;
}
