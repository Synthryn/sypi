import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fuzzyMatch } from "@synthryn/sypi-tui";
import { type Static, Type } from "typebox";
import { Compile } from "typebox/compile";
import { themeIdentityName, type ThemeInfo } from "../theme/theme.ts";

const ThemeGalleryDepthSchema = Type.Union([
  Type.Literal("truecolor"),
  Type.Literal("256color"),
  Type.Literal("16color"),
]);
const ThemeGalleryFamilySchema = Type.Literal("dark");
const ThemeGalleryAccessibilitySchema = Type.Object(
  {
    backgrounds: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
    contrast: Type.String({ minLength: 1 }),
    colorVision: Type.String({ minLength: 1 }),
    nonColorCues: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
  },
  { additionalProperties: false },
);
const ThemeGalleryThemeSchema = Type.Object(
  {
    name: Type.String({ minLength: 1 }),
    label: Type.String({ minLength: 1 }),
    family: ThemeGalleryFamilySchema,
    depth: ThemeGalleryDepthSchema,
    pair: Type.Null(),
    accessibility: ThemeGalleryAccessibilitySchema,
    previewFixture: Type.String({ minLength: 1 }),
  },
  { additionalProperties: true },
);
const ThemeGalleryFixtureSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    theme: Type.String({ minLength: 1 }),
  },
  { additionalProperties: true },
);
const ThemeGalleryCatalogSchema = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    themes: Type.Array(ThemeGalleryThemeSchema),
    previewFixtures: Type.Array(ThemeGalleryFixtureSchema),
  },
  { additionalProperties: false },
);
const validateThemeGalleryCatalog = Compile(ThemeGalleryCatalogSchema);
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

export type ThemeGalleryCatalog = Static<typeof ThemeGalleryCatalogSchema>;
export type ThemeGalleryCatalogTheme = Static<typeof ThemeGalleryThemeSchema>;

export interface ThemeGalleryEntry {
  readonly name: string;
  readonly label: string;
  readonly family: ThemeGalleryCatalogTheme["family"] | "unknown";
  readonly depth: ThemeGalleryCatalogTheme["depth"] | "unknown";
  readonly pair?: string;
  readonly previewFixture?: string;
  readonly accessibility: {
    readonly contrast: string;
    readonly colorVision: string;
    readonly nonColorCues: readonly string[];
  };
  readonly source: "catalog" | "available";
}

function catalogError(): Error {
  return new Error("invalid theme gallery catalog");
}

/** Validate versioned metadata supplied by an optional theme pack. */
export function parseThemeGalleryCatalog(value: unknown): ThemeGalleryCatalog {
  if (!validateThemeGalleryCatalog.Check(value)) throw catalogError();
  const catalog = value as ThemeGalleryCatalog;
  const names = new Set<string>();
  const fixtures = new Set<string>();
  for (const entry of catalog.themes) {
    if (names.has(entry.name)) throw catalogError();
    names.add(entry.name);
  }
  for (const fixture of catalog.previewFixtures) {
    if (fixtures.has(fixture.id) || !names.has(fixture.theme)) throw catalogError();
    fixtures.add(fixture.id);
  }
  for (const entry of catalog.themes) {
    if (!fixtures.has(entry.previewFixture)) throw catalogError();
  }
  for (const entry of catalog.themes) {
    const fixture = catalog.previewFixtures.find(
      (candidate) => candidate.id === entry.previewFixture,
    );
    if (fixture?.theme !== entry.name) throw catalogError();
  }
  return catalog;
}

/** Read colocated pack metadata without making optional galleries a startup requirement. */
export function readThemeGalleryCatalog(path: string): ThemeGalleryCatalog | undefined {
  try {
    if (!existsSync(path)) return undefined;
    return parseThemeGalleryCatalog(JSON.parse(readFileSync(path, "utf8")) as unknown);
  } catch {
    return undefined;
  }
}

function catalogPaths(themes: readonly ThemeInfo[]): string[] {
  const paths = new Set<string>();
  for (const themeInfo of themes) {
    if (themeInfo.path === undefined) continue;
    const themeDir = dirname(themeInfo.path);
    paths.add(join(themeDir, "..", "gallery.json"));
    paths.add(join(themeDir, "../../../bundled-extensions/sypi-theme/gallery.json"));
    paths.add(join(themeDir, "../../../../../extensions/core/sypi-theme/gallery.json"));
  }
  if (themes.some((themeInfo) => themeInfo.path === undefined)) {
    paths.add(join(MODULE_DIR, "../../../bundled-extensions/sypi-theme/gallery.json"));
    paths.add(join(MODULE_DIR, "../../../../../extensions/core/sypi-theme/gallery.json"));
  }
  return [...paths];
}

function catalogsForThemes(
  themes: readonly ThemeInfo[],
  explicit: ThemeGalleryCatalog | undefined,
): ThemeGalleryCatalog[] {
  const catalogs = catalogPaths(themes)
    .map((path) => readThemeGalleryCatalog(path))
    .filter((catalog): catalog is ThemeGalleryCatalog => catalog !== undefined);
  if (explicit !== undefined) catalogs.push(explicit);
  return catalogs;
}

function entrySearchText(entry: ThemeGalleryEntry): string {
  return [
    entry.name,
    entry.label,
    entry.family,
    entry.depth,
    entry.pair ?? "",
    entry.accessibility.contrast,
    entry.accessibility.colorVision,
    ...entry.accessibility.nonColorCues,
  ]
    .join(" ")
    .toLowerCase();
}

function isLegacyLightThemeName(name: string): boolean {
  const identity = name.replace(/-(?:16|256)$/u, "");
  return (
    identity === "light" || identity.endsWith("-light") || identity.endsWith("-light-contrast")
  );
}

/** Resolve optional pack metadata against themes reachable in current process. */
export function buildThemeGalleryEntries(
  themes: readonly ThemeInfo[],
  catalog?: ThemeGalleryCatalog,
): readonly ThemeGalleryEntry[] {
  const entriesByName = new Map<string, ThemeGalleryCatalogTheme>();
  for (const themeCatalog of catalogsForThemes(themes, catalog)) {
    for (const entry of themeCatalog.themes) entriesByName.set(entry.name, entry);
  }

  const raw: ThemeGalleryEntry[] = [];
  for (const themeInfo of themes) {
    if (isLegacyLightThemeName(themeInfo.name)) continue;
    const metadata = entriesByName.get(themeInfo.name);
    if (metadata === undefined) {
      raw.push({
        name: themeInfo.name,
        label: themeInfo.name,
        family: "unknown",
        depth: "unknown",
        accessibility: {
          contrast: "metadata unavailable",
          colorVision: "metadata unavailable",
          nonColorCues: ["theme name"],
        },
        source: "available",
      });
      continue;
    }
    raw.push({
      name: metadata.name,
      label: metadata.label,
      family: metadata.family,
      depth: metadata.depth,
      previewFixture: metadata.previewFixture,
      accessibility: {
        contrast: metadata.accessibility.contrast,
        colorVision: metadata.accessibility.colorVision,
        nonColorCues: metadata.accessibility.nonColorCues,
      },
      source: "catalog",
    });
  }
  const identities = new Map<string, ThemeGalleryEntry>();
  for (const entry of raw) {
    if (entry.depth !== "truecolor" && entry.depth !== "unknown") continue;
    const identity = themeIdentityName(entry.name);
    const existing = identities.get(identity);
    const preferred = existing === undefined;
    if (!preferred) continue;
    identities.set(identity, {
      ...entry,
      name: identity,
    });
  }
  return sortThemeGalleryEntries([...identities.values()]);
}

function familyGroupRank(family: ThemeGalleryEntry["family"]): number {
  return family === "unknown" ? 1 : 0;
}

/** Grouped by dark metadata, then deterministic label order within each group. */
function sortThemeGalleryEntries(entries: readonly ThemeGalleryEntry[]): ThemeGalleryEntry[] {
  return [...entries].toSorted(
    (first, second) =>
      familyGroupRank(first.family) - familyGroupRank(second.family) ||
      first.label.localeCompare(second.label),
  );
}

/** Search names and catalog facts while preserving deterministic relevance ties. */
export function searchThemeGallery(
  entries: readonly ThemeGalleryEntry[],
  query: string,
): readonly ThemeGalleryEntry[] {
  const trimmed = query.trim();
  if (!trimmed) return entries;
  const matches: Array<{ entry: ThemeGalleryEntry; score: number }> = [];
  for (const entry of entries) {
    const result = fuzzyMatch(trimmed, entrySearchText(entry));
    if (!result.matches) continue;
    const candidate = { entry, score: result.score };
    let insertionIndex = matches.length;
    for (let index = 0; index < matches.length; index += 1) {
      const existing = matches[index];
      if (
        existing !== undefined &&
        (candidate.score < existing.score ||
          (candidate.score === existing.score &&
            candidate.entry.name.localeCompare(existing.entry.name) < 0))
      ) {
        insertionIndex = index;
        break;
      }
    }
    matches.splice(insertionIndex, 0, candidate);
  }
  return matches.map((candidate) => candidate.entry);
}
