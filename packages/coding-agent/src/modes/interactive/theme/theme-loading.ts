import * as fs from "node:fs";
import * as path from "node:path";
import { getCapabilities } from "@synthryn/sypi-tui";
import { getCustomThemesDir, getThemesDir } from "../../../config.ts";
import type { AppearanceMode } from "../../../core/appearance.ts";
import {
  darkCanvas,
  isDarkSurface,
  isNoColorEnabled,
  resolveThemeColors,
  withThemeColorFallbacks,
  type ColorMode,
  type ThemeBg,
  type ThemeColor,
} from "./theme-palette.ts";
import { Theme, type ThemeJson, validateThemeJson } from "./theme-model.ts";

export const DEFAULT_THEME = "synthryn";

/** The removed high-contrast variant remains readable for older saved settings. */
const LEGACY_THEME_ALIASES: Readonly<Record<string, string>> = {
  "synthryn-contrast": DEFAULT_THEME,
};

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
    );
    if (embeddedThemes) {
      BUILTIN_THEMES = embeddedThemes;
      BUILTIN_THEMES_ARE_EMBEDDED = true;
    } else {
      const themesDir = getThemesDir();
      const themes = fs
        .readdirSync(themesDir)
        .filter((file) => file.endsWith(".json") && file !== "theme-schema.json")
        .toSorted()
        .map((file: string) => {
          const themePath = path.join(themesDir, file);
          const themeJson = parseBuiltinThemeJsonContent(
            themePath,
            fs.readFileSync(themePath, "utf-8"),
          );
          return themeJson === undefined ? undefined : ([themeJson.name, themeJson] as const);
        })
        .filter((entry): entry is readonly [string, ThemeJson] => entry !== undefined);
      BUILTIN_THEMES = Object.fromEntries(themes);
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
): Record<string, ThemeJson> | undefined {
  if (embeddedThemes !== undefined) {
    try {
      const parsed: unknown = JSON.parse(embeddedThemes);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return undefined;
      }
      const themes: Array<readonly [string, ThemeJson]> = [];
      for (const [name, value] of Object.entries(parsed)) {
        if (isLightCanvas(value)) continue;
        const themeJson = parseThemeJson(`embedded theme ${name}`, value);
        if (themeJson.name !== name) {
          throw new Error(
            `Embedded theme key "${name}" does not match its name "${themeJson.name}"`,
          );
        }
        themes.push([name, themeJson]);
      }
      return themes.length === 0 ? undefined : Object.fromEntries(themes);
    } catch {
      return undefined;
    }
  }
  if (embeddedDark === undefined) return undefined;

  try {
    return { dark: parseThemeJsonContent("embedded dark theme", embeddedDark) };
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
    if (isLegacyLightThemeName(themeInfo.name)) return;
    if (themeInfo.name === "dark") return;
    if (isRetiredThemeName(themeInfo.name)) return;
    if (withoutCapabilitySuffix(themeInfo.name) !== themeInfo.name) return;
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
      `Invalid theme name "${name}": theme names cannot contain "/" because it is reserved for legacy settings migration.`,
    );
  }
}

function isLightCanvas(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "canvas" in value &&
    value.canvas === "light"
  );
}

function parseThemeJson(label: string, json: unknown): ThemeJson {
  if (isLightCanvas(json)) {
    throw new Error(`Light themes are not supported: theme "${label}" must use "canvas": "dark"`);
  }
  if (typeof json === "object" && json !== null && !Array.isArray(json) && !("canvas" in json)) {
    throw new Error(
      `Invalid theme "${label}": add "canvas": "dark" to normalize every surface to the dark canvas.`,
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
      errorMessage += "\nSee the built-in dark themes for reference values.";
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

function parseJsonContent(label: string, content: string): unknown {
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
  return json;
}

function parseThemeJsonContent(label: string, content: string): ThemeJson {
  return parseThemeJson(label, parseJsonContent(label, content));
}

function parseBuiltinThemeJsonContent(label: string, content: string): ThemeJson | undefined {
  const json = parseJsonContent(label, content);
  return isLightCanvas(json) ? undefined : parseThemeJson(label, json);
}

export function loadThemeJson(
  name: string,
  registeredThemes: ReadonlyMap<string, Theme> = new Map(),
): ThemeJson {
  const canonicalName = resolveLegacyThemeAlias(name);
  if (canonicalName !== name) {
    return loadThemeJson(canonicalName, registeredThemes);
  }
  if (isLegacyLightThemeName(name)) {
    throw new Error(`Light themes are not supported: theme "${name}" must use "canvas": "dark"`);
  }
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

function createTheme(
  themeJson: ThemeJson,
  mode?: ColorMode,
  sourcePath?: string,
  displayName?: string,
): Theme {
  const colorMode = mode ?? detectColorMode();
  const resolvedColors = resolveThemeColors(
    withThemeColorFallbacks(themeJson.colors),
    themeJson.vars,
  );
  const resolvedVars = resolveThemeColors(themeJson.vars ?? {});
  const fgColors: Record<ThemeColor, string | number> = {} as Record<ThemeColor, string | number>;
  const bgColors: Record<ThemeBg, string | number> = {} as Record<ThemeBg, string | number>;
  const terminalBackground =
    resolvedVars["surfaceBase"] !== undefined && isDarkSurface(resolvedVars["surfaceBase"])
      ? resolvedVars["surfaceBase"]
      : darkCanvas;
  const cardBackground =
    resolvedVars["surfaceLift"] !== undefined && isDarkSurface(resolvedVars["surfaceLift"])
      ? resolvedVars["surfaceLift"]
      : terminalBackground;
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
      bgColors[key as ThemeBg] = value;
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
  bgColors.cardBg = cardBackground;
  return new Theme(fgColors, bgColors, colorMode, {
    name: displayName ?? themeJson.name,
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
  const canonicalName = resolveLegacyThemeAlias(name);
  if (isLegacyLightThemeName(canonicalName)) {
    throw new Error(
      `Light themes are not supported: theme "${canonicalName}" must use "canvas": "dark"`,
    );
  }
  const colorMode = mode ?? detectColorMode();
  const resolvedName =
    mode === undefined ? resolveBuiltinThemeVariant(canonicalName, colorMode) : canonicalName;
  const themeJson = loadThemeJson(resolvedName, registeredThemes);
  if (isBuiltinTheme(resolvedName)) {
    return createTheme(
      themeJson,
      colorMode,
      undefined,
      resolvedName === canonicalName ? undefined : canonicalName,
    );
  }
  const registeredTheme = registeredThemes.get(canonicalName);
  if (registeredTheme) return registeredTheme;
  return createTheme(themeJson, colorMode);
}

function detectColorMode(): ColorMode {
  if (isNoColorEnabled()) return "none";
  if (getCapabilities().trueColor) return "truecolor";
  return (process.env["TERM"] ?? "").includes("256color") ? "256color" : "16color";
}

function resolveBuiltinThemeVariant(name: string, mode: ColorMode): string {
  if (mode !== "16color" && mode !== "256color") return name;
  if (name.endsWith(`-${mode === "16color" ? "16" : "256"}`)) return name;
  const variant = `${name}-${mode === "16color" ? "16" : "256"}`;
  return isBuiltinTheme(variant) ? variant : name;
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
      // The kept dark twin stands in for a culled identity.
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

function isLegacyLightThemeName(name: string): boolean {
  const identity = withoutCapabilitySuffix(name);
  return identity === "light";
}

function isRetiredGeneratedThemeName(name: string): boolean {
  return name.startsWith("sypi-");
}

function isRetiredThemeName(name: string): boolean {
  return resolveLegacyThemeAlias(name) !== name || isRetiredGeneratedThemeName(name);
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

function resolveLegacyThemeAlias(themeName: string): string {
  const identity = baseIdentity(themeName);
  return LEGACY_THEME_ALIASES[identity] ?? themeName;
}

/** Collapse family and terminal-depth variants into one user-visible identity. */
export function themeIdentityName(themeName: string): string {
  const identity = baseIdentity(themeName);
  return LEGACY_THEME_ALIASES[identity] ?? CULLED_THEME_ALIASES[identity] ?? identity;
}

/** Resolve one identity to its dark file; color depth is quantized later by Theme. */
export function resolveThemeAppearance(
  identity: string,
  _appearance: AppearanceMode,
  _terminalTheme: TerminalTheme,
  availableThemes: readonly string[] = getAvailableThemes(),
): string | undefined {
  // `dark` was the old default identity. Keep old settings readable, but make
  // them paint the shipped Synthryn palette instead of reviving the retired
  // yellow-heavy compatibility file.
  const canonical =
    identity === "dark" || identity === "light" ? DEFAULT_THEME : themeIdentityName(identity);
  if (availableThemes.includes(canonical)) return canonical;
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
  _terminalTheme: TerminalTheme,
): string | undefined {
  const autoTheme = parseAutoThemeSetting(themeSetting);
  if (autoTheme) {
    return resolveThemeAppearance(autoTheme.darkTheme, "dark", "dark");
  }
  if (themeSetting?.includes("/")) return undefined;
  if (typeof themeSetting === "string") {
    return resolveThemeAppearance(themeSetting, "dark", "dark") ?? themeSetting;
  }
  return DEFAULT_THEME;
}
