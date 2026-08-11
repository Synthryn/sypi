import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fuzzyMatch } from "@synthryn/sypi-tui";
import { type Static, Type } from "typebox";
import { Compile } from "typebox/compile";
import { themeIdentityName, type ThemeInfo } from "../theme/theme.ts";

const ThemeGalleryDepthSchema = Type.Union([
  Type.Literal("truecolor"),
  Type.Literal("256color"),
  Type.Literal("16color"),
]);
const ThemeGalleryFamilySchema = Type.Union([
  Type.Literal("dark"),
  Type.Literal("light"),
  Type.Literal("neutral"),
]);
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
    pair: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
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
    if (entry.pair === null) continue;
    if (entry.pair === entry.name) throw catalogError();
    const pair = catalog.themes.find((candidate) => candidate.name === entry.pair);
    if (
      pair === undefined ||
      pair.pair !== entry.name ||
      pair.family === entry.family ||
      pair.depth !== entry.depth
    ) {
      throw catalogError();
    }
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
    paths.add(join(dirname(themeInfo.path), "..", "gallery.json"));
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

/** Resolve optional pack metadata against themes reachable in current process. */
export function buildThemeGalleryEntries(
  themes: readonly ThemeInfo[],
  catalog?: ThemeGalleryCatalog,
): readonly ThemeGalleryEntry[] {
  const entriesByName = new Map<string, ThemeGalleryCatalogTheme>();
  for (const themeCatalog of catalogsForThemes(themes, catalog)) {
    for (const entry of themeCatalog.themes) entriesByName.set(entry.name, entry);
  }

  const raw = themes.map<ThemeGalleryEntry>((themeInfo) => {
    const metadata = entriesByName.get(themeInfo.name);
    if (metadata === undefined) {
      return {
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
      };
    }
    return {
      name: metadata.name,
      label: metadata.label,
      family: metadata.family,
      depth: metadata.depth,
      ...(metadata.pair === null ? {} : { pair: metadata.pair }),
      previewFixture: metadata.previewFixture,
      accessibility: {
        contrast: metadata.accessibility.contrast,
        colorVision: metadata.accessibility.colorVision,
        nonColorCues: metadata.accessibility.nonColorCues,
      },
      source: "catalog",
    };
  });
  const identities = new Map<string, ThemeGalleryEntry>();
  for (const entry of raw) {
    if (entry.depth !== "truecolor" && entry.depth !== "unknown") continue;
    const identity = themeIdentityName(entry.name);
    const existing = identities.get(identity);
    const preferred =
      existing === undefined || (existing.family === "light" && entry.family !== "light");
    if (!preferred) continue;
    const label = identity === entry.name ? entry.label : entry.label.replace(/\s+light$/iu, "");
    identities.set(identity, {
      ...entry,
      name: identity,
      label,
      family: raw.some(
        (candidate) =>
          (candidate.depth === "truecolor" || candidate.depth === "unknown") &&
          candidate.family !== entry.family &&
          themeIdentityName(candidate.name) === identity,
      )
        ? "neutral"
        : entry.family,
    });
  }
  return sortThemeGalleryEntries([...identities.values()]);
}

/** Identity sort groups: paired (dark+light) first, then standalone dark and
 *  light families, unknowns last. Prevents a canvas-light identity like
 *  parchment from interleaving alphabetically among dark themes. */
const FAMILY_GROUP_RANK: Readonly<Record<ThemeGalleryCatalogTheme["family"], number>> = {
  neutral: 0,
  dark: 1,
  light: 2,
};

function familyGroupRank(family: ThemeGalleryEntry["family"]): number {
  return family === "unknown" ? 3 : FAMILY_GROUP_RANK[family];
}

/** Grouped by appearance, then deterministic label order within each group. */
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
