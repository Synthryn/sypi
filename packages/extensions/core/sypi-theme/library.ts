/**
 * sypi-theme/library — the shipped set, where it lands on disk, and which
 * member of it a terminal gets.
 *
 * Colour support and background are read from an environment passed in, never
 * from ambient `process.env`: a detector that reads the world directly gives a
 * different answer on a machine where the variable is unset, and that is a bug
 * that only ever reproduces somewhere else.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extensionStateDir } from "@synthryn/sypi-coding-agent/extension-api";
import type { ThemeAccessibility, ThemeDepth, ThemeFamily, ThemeSpec } from "./audit.ts";
import libraryData from "./library.json" with { type: "json" };
import { generatedThemeAccessibility, generatedThemeSpecs } from "./recipes.ts";
import { type ThemeDocument, ThemeError, readTheme } from "./theme-file.ts";

/** Where the bundled library lives inside this domain. */
const BUNDLE = fileURLToPath(new URL(".", import.meta.url));
const GALLERY_FILE = "gallery.json";

/** The collection every theme - bundled, user-authored, or mirrored - lives in. */
export const THEME_STATE_SUBDIR = "themes";

export const DEFAULT_THEME: string = libraryData.default;

/** Built-ins are authored SyPi work; this records provenance without borrowing palette identity. */
export const BUILTIN_THEME_PROVENANCE = {
  owner: "SyPi",
  method: "semantic LCh recipe derivation and local accessibility audit",
  externalPaletteInput: false,
} as const;

/** Number of user-selectable built-in visual identities, independent of runtime variants. */
export const BUILTIN_THEME_IDENTITY_COUNT = 28;

const bundledThemes = libraryData.themes as unknown as ThemeSpec[];

function familyBackgrounds(family: ThemeFamily): readonly [string, string] {
  const base = bundledThemes.find(
    (spec) => spec.name === (family === "dark" ? DEFAULT_THEME : `${DEFAULT_THEME}-light`),
  );
  if (base === undefined) throw new Error(`missing ${family} theme backgrounds`);
  return base.backgrounds;
}

function generatedThemes(): ThemeSpec[] {
  const accessibility = generatedThemeAccessibility();
  return generatedThemeSpecs().map((spec) => ({
    name: spec.name,
    file: `themes/${spec.name}.json`,
    family: spec.family,
    depth: "truecolor",
    backgrounds: familyBackgrounds(spec.family),
    label: spec.label,
    summary: spec.summary,
    accessibility,
  }));
}

export function libraryThemes(): ThemeSpec[] {
  return [...bundledThemes, ...generatedThemes()];
}

function identityName(name: string): string {
  const withoutDepth = name.replace(/-(?:16|256)$/u, "");
  if (withoutDepth === "dark" || withoutDepth === "light") return DEFAULT_THEME;
  if (withoutDepth.endsWith("-light-contrast")) {
    return `${withoutDepth.slice(0, -"-light-contrast".length)}-contrast`;
  }
  return withoutDepth.endsWith("-light") ? withoutDepth.slice(0, -"-light".length) : withoutDepth;
}

/** One canonical row per built-in visual family; depth and appearance stay runtime details. */
export function builtinThemeIdentities(): readonly string[] {
  const identities = libraryThemes()
    .filter((spec) => spec.depth === "truecolor" && spec.name !== "parchment")
    .map((spec) => identityName(spec.name));
  return [...new Set(identities)].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export type ThemeAppearance = "system" | "dark" | "light";

/** Persisted selection has a stable identity and independent appearance policy. */
export interface ThemePreference {
  readonly identity: string;
  readonly appearance: ThemeAppearance;
}

export type ThemePreferenceMigration =
  | { readonly preference: ThemePreference; readonly migrated: boolean }
  | { readonly preference: undefined; readonly migrated: false; readonly reason: string };

function appearanceFromLegacyName(name: string): ThemeAppearance {
  const withoutDepth = name.replace(/-(?:16|256)$/u, "");
  return withoutDepth.includes("-light") || withoutDepth === "light" ? "light" : "system";
}

/**
 * Interpret old single-name and light/dark pair pins without preserving depth
 * suffixes as user choices. Invalid, mixed-family and unknown values explain
 * why recovery must return to automatic selection.
 */
export function migrateThemePreference(value: unknown): ThemePreferenceMigration {
  if (typeof value !== "string" || value.trim() === "") {
    return {
      preference: undefined,
      migrated: false,
      reason: "theme preference must be a non-empty string",
    };
  }
  const trimmed = value.trim();
  const parts = trimmed.split("/");
  if (parts.length > 2 || parts.some((part) => part.trim() === "")) {
    return {
      preference: undefined,
      migrated: false,
      reason: "theme preference must name one theme or one light/dark pair",
    };
  }
  const names = parts.map((part) => part.trim());
  const identities = names.map(identityName);
  if (!identities.every((identity) => builtinThemeIdentities().includes(identity))) {
    return {
      preference: undefined,
      migrated: false,
      reason: "theme preference names an unknown built-in identity",
    };
  }
  if (new Set(identities).size !== 1) {
    return {
      preference: undefined,
      migrated: false,
      reason: "theme light/dark pair must resolve to one identity",
    };
  }
  const identity = identities[0];
  if (identity === undefined) {
    return { preference: undefined, migrated: false, reason: "theme preference has no identity" };
  }
  const appearance = parts.length === 2 ? "system" : appearanceFromLegacyName(names[0] ?? "");
  return {
    preference: { identity, appearance },
    migrated: trimmed !== identity || appearance !== "system",
  };
}

/** Resolve canonical preference to an installed runtime file; color depth is never a picker choice. */
export function resolveThemePreference(
  preference: ThemePreference,
  selection: Pick<Selection, "depth" | "family" | "available">,
): string | undefined {
  const family = preference.appearance === "system" ? selection.family : preference.appearance;
  const identity = identityName(preference.identity);
  const light = identity.endsWith("-contrast")
    ? `${identity.slice(0, -"-contrast".length)}-light-contrast`
    : `${identity}-light`;
  const base = family === "light" ? light : identity;
  const suffix =
    selection.depth === "truecolor" ? "" : selection.depth === "palette" ? "-256" : "-16";
  for (const candidate of [`${base}${suffix}`, base]) {
    if (selection.available.includes(candidate)) return candidate;
  }
  return undefined;
}

export interface ThemeGalleryCatalog {
  readonly schemaVersion: 1;
  readonly themes: readonly ThemeGalleryCatalogTheme[];
  readonly previewFixtures: readonly ThemeGalleryPreviewFixture[];
}

export interface ThemeGalleryCatalogTheme {
  readonly name: string;
  readonly label: string;
  readonly family: ThemeFamily;
  readonly depth: "truecolor" | "256color" | "16color";
  readonly pair: string | null;
  readonly accessibility: ThemeAccessibility & { readonly backgrounds: readonly string[] };
  readonly previewFixture: string;
}

export interface ThemeGalleryPreviewFixture {
  readonly id: string;
  readonly theme: string;
  readonly viewport: { readonly columns: number; readonly rows: number };
  readonly regions: readonly {
    readonly id: string;
    readonly role: string;
    readonly kind: "foreground" | "background";
  }[];
}

const GALLERY_ACCESSIBILITY: ThemeAccessibility = {
  contrast: "audited contrast range",
  colorVision: "audited signal separation",
  nonColorCues: ["labels", "cursor", "diff markers"],
};

const GALLERY_REGIONS: ThemeGalleryPreviewFixture["regions"] = [
  { id: "title", role: "mdHeading", kind: "foreground" },
  { id: "selection", role: "selectedBg", kind: "background" },
  { id: "success", role: "success", kind: "foreground" },
  { id: "warning", role: "warning", kind: "foreground" },
  { id: "error", role: "error", kind: "foreground" },
  { id: "diff-added", role: "toolDiffAdded", kind: "foreground" },
  { id: "diff-removed", role: "toolDiffRemoved", kind: "foreground" },
];

function galleryDepth(depth: ThemeDepth): ThemeGalleryCatalogTheme["depth"] {
  if (depth === "truecolor") return "truecolor";
  return depth === "palette" ? "256color" : "16color";
}

function galleryLabel(spec: ThemeSpec): string {
  return spec.label ?? spec.name.replaceAll("-", " ");
}

function themePair(spec: ThemeSpec, names: ReadonlySet<string>): string | null {
  const paired = spec.name.endsWith("-light")
    ? spec.name.slice(0, -"-light".length)
    : `${spec.name}-light`;
  return names.has(paired) ? paired : null;
}

/** Catalog adjacent to mirrored themes; each shipped palette owns a preview fixture. */
export function themeGalleryCatalog(): ThemeGalleryCatalog {
  const specs = libraryThemes();
  const names = new Set(specs.map((spec) => spec.name));
  return {
    schemaVersion: 1,
    themes: specs.map((spec) => ({
      name: spec.name,
      label: galleryLabel(spec),
      family: spec.family,
      depth: galleryDepth(spec.depth),
      pair: themePair(spec, names),
      accessibility: {
        backgrounds: spec.backgrounds,
        ...(spec.accessibility ?? GALLERY_ACCESSIBILITY),
      },
      previewFixture: `${spec.name}-preview`,
    })),
    previewFixtures: specs.map((spec) => ({
      id: `${spec.name}-preview`,
      theme: spec.name,
      viewport: { columns: 20, rows: 7 },
      regions: GALLERY_REGIONS,
    })),
  };
}

export function bundledPath(spec: ThemeSpec): string {
  return join(BUNDLE, spec.file);
}

export function themesStateDir(): string {
  return extensionStateDir(THEME_STATE_SUBDIR);
}

export interface SeedResult {
  readonly written: string[];
  readonly failed: string[];
}

function galleryDestination(themesDir: string): string {
  return join(themesDir, "..", GALLERY_FILE);
}

function copyIfDifferent(source: string, destination: string, overwrite: boolean): boolean {
  const content = readFileSync(source, "utf8");
  if (existsSync(destination) && (!overwrite || readFileSync(destination, "utf8") === content)) {
    return false;
  }
  writeFileSync(destination, content);
  return true;
}

/**
 * Copy any bundled theme the user does not already have. Write-if-absent, so a
 * hand-edited copy is permanent - the seed is a starting point, not a source of
 * truth that keeps reasserting itself.
 */
export function seedThemes(target: string = themesStateDir()): SeedResult {
  mkdirSync(target, { recursive: true });
  const written: string[] = [];
  const failed: string[] = [];
  for (const spec of libraryThemes()) {
    const destination = join(target, `${spec.name}.json`);
    if (existsSync(destination)) continue;
    try {
      writeFileSync(destination, readFileSync(bundledPath(spec), "utf8"));
      written.push(spec.name);
    } catch {
      failed.push(spec.name);
    }
  }
  try {
    copyIfDifferent(join(BUNDLE, GALLERY_FILE), galleryDestination(target), false);
  } catch {
    failed.push("gallery metadata");
  }
  return { written, failed };
}

/**
 * Mirror the themes collection into the host's own themes directory, which is
 * where its loader and its picker look. A derived copy: an edit to the sypi
 * copy propagates, an edit to the mirror is overwritten.
 */
export function mirrorThemes(hostThemesDir: string, source: string = themesStateDir()): string[] {
  mkdirSync(hostThemesDir, { recursive: true });
  const mirrored: string[] = [];
  let names: string[];
  try {
    names = readdirSync(source).filter((file) => file.endsWith(".json"));
  } catch {
    return mirrored;
  }
  for (const file of names) {
    try {
      const content = readFileSync(join(source, file), "utf8");
      const destination = join(hostThemesDir, file);
      if (!existsSync(destination) || readFileSync(destination, "utf8") !== content) {
        writeFileSync(destination, content);
      }
      mirrored.push(file.replace(/\.json$/u, ""));
    } catch {
      // A theme that cannot be mirrored is reported by the load check, not here.
    }
  }
  try {
    const catalog = join(dirname(source), GALLERY_FILE);
    if (existsSync(catalog)) copyIfDifferent(catalog, galleryDestination(hostThemesDir), true);
  } catch {
    // Themes remain usable when optional gallery metadata cannot be mirrored.
  }
  return mirrored;
}

/**
 * Load every theme in the collection, separating the ones that load from the
 * ones that do not. A theme that fails validation is named with its reason
 * rather than quietly skipped - that is the whole point of the strict parse.
 */
export function loadCollection(source: string = themesStateDir()): {
  loaded: ThemeDocument[];
  broken: Array<{ name: string; reason: string }>;
} {
  const loaded: ThemeDocument[] = [];
  const broken: Array<{ name: string; reason: string }> = [];
  let files: string[];
  try {
    files = readdirSync(source).filter((file) => file.endsWith(".json"));
  } catch {
    return { loaded, broken };
  }
  for (const file of files.toSorted()) {
    const name = file.replace(/\.json$/u, "");
    try {
      loaded.push(readTheme(join(source, file)));
    } catch (cause) {
      broken.push({
        name,
        reason: cause instanceof ThemeError ? cause.message : String(cause),
      });
    }
  }
  return { loaded, broken };
}

// ── terminal capability ─────────────────────────────────────────────────────

/**
 * What the terminal can render. `palette` is the honest default when nothing
 * says otherwise: the host emits 24-bit whenever it believes the terminal has
 * it, and a terminal that quantizes 24-bit itself turns a derived palette into
 * something else entirely. SSH drops COLORTERM, so "unset" means "do not risk it".
 */
export function detectDepth(env: NodeJS.ProcessEnv): ThemeDepth {
  const colorTerm = (env["COLORTERM"] ?? "").toLowerCase();
  if (colorTerm === "truecolor" || colorTerm === "24bit") return "truecolor";
  const term = (env["TERM"] ?? "").toLowerCase();
  if (term.endsWith("-direct")) return "truecolor";
  if (term.includes("256color")) return "palette";
  if (term === "" || term === "dumb") return "ansi16";
  return "ansi16";
}

/**
 * Whether the terminal background is dark or light, from `COLORFGBG` - the one
 * portable hint available without querying the terminal. Dark when absent,
 * because that is what most terminals are and a wrong guess toward dark is the
 * cheaper mistake.
 */
export function detectFamily(env: NodeJS.ProcessEnv): ThemeFamily {
  const parts = (env["COLORFGBG"] ?? "").split(";");
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const index = Number.parseInt((parts[i] ?? "").trim(), 10);
    if (!Number.isInteger(index) || index < 0 || index > 255) continue;
    // Palette 0-6 and the greys below 244 are dark grounds; 7, 15 and the pale
    // greys are light. Anything else is a colour scheme we should not guess at.
    if (index === 7 || index === 15 || index >= 250) return "light";
    return "dark";
  }
  return "dark";
}

export interface Selection {
  readonly depth: ThemeDepth;
  readonly family: ThemeFamily;
  /** Theme names that actually exist, so a selection never names a missing file. */
  readonly available: readonly string[];
}

/**
 * The theme for a terminal, when the profile does not pin one. Falls back along
 * the same axis it selects on - a 16-colour terminal would rather have a
 * palette theme than a 24-bit one - and finally to the library default.
 */
export function selectTheme(selection: Selection): string {
  const suffix: Record<ThemeDepth, string> = {
    truecolor: "",
    palette: "-256",
    ansi16: "-16",
  };
  const base = selection.family === "light" ? "synthryn-light" : "synthryn";
  const order: ThemeDepth[] =
    selection.depth === "ansi16"
      ? ["ansi16", "palette", "truecolor"]
      : selection.depth === "palette"
        ? ["palette", "truecolor"]
        : ["truecolor"];
  for (const depth of order) {
    const candidate = `${base}${suffix[depth]}`;
    if (selection.available.includes(candidate)) return candidate;
  }
  return DEFAULT_THEME;
}
