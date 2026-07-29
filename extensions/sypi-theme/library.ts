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
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stateDir } from "../../core/index.ts";
import type { ThemeDepth, ThemeFamily, ThemeSpec } from "./audit.ts";
import libraryData from "./library.json" with { type: "json" };
import { type ThemeDocument, ThemeError, readTheme } from "./theme-file.ts";

/** Where the bundled library lives inside this domain. */
const BUNDLE = fileURLToPath(new URL(".", import.meta.url));

/** The collection every theme - bundled, user-authored, or mirrored - lives in. */
export const THEME_STATE_SUBDIR = "themes";

export const DEFAULT_THEME: string = libraryData.default;

export function libraryThemes(): ThemeSpec[] {
  return libraryData.themes as unknown as ThemeSpec[];
}

export function bundledPath(spec: ThemeSpec): string {
  return join(BUNDLE, spec.file);
}

export function themesStateDir(): string {
  return stateDir(THEME_STATE_SUBDIR);
}

export interface SeedResult {
  readonly written: string[];
  readonly failed: string[];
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
