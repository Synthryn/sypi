import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type CancelClaim,
  Container,
  decodeKittyPrintable,
  fuzzyMatch,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  SelectList,
  type SelectItem,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import { type Static, Type } from "typebox";
import { Compile } from "typebox/compile";
import {
  DEFAULT_PRESENTATION_SELECTION,
  presentationSemanticCues,
  resolvePresentationGlyph,
  type PresentationSelection,
  type TerminalPresentationCapabilities,
} from "../theme/presentation-profile.ts";
import {
  getAvailableThemesWithPaths,
  getSelectListTheme,
  getThemeByName,
  themeIdentityName,
  type Theme,
  type ThemeInfo,
  theme,
} from "../theme/theme.ts";
import type { AppearanceMode } from "../../../core/appearance.ts";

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

export interface ThemeGalleryOptions {
  readonly currentTheme: string;
  readonly appearance?: AppearanceMode;
  readonly onSelect: (themeName: string, appearance: AppearanceMode) => void;
  readonly onCancel: () => void;
  readonly onPreview: (themeName: string, appearance: AppearanceMode) => void;
  readonly catalog?: ThemeGalleryCatalog;
  readonly availableThemes?: readonly ThemeInfo[];
  readonly presentation?: PresentationSelection;
  readonly presentationCapabilities?: TerminalPresentationCapabilities;
}

const DEFAULT_PRESENTATION_CAPABILITIES: TerminalPresentationCapabilities = {
  colorDepth: "16color",
  unicode: true,
  enhancedGlyphs: true,
  reducedMotion: false,
};
const APPEARANCE_VALUE_PREFIX = "\u0000theme-gallery-appearance-";
const APPEARANCE_MODES: readonly AppearanceMode[] = ["system", "dark", "light"];

function appearanceValue(appearance: AppearanceMode): string {
  return `${APPEARANCE_VALUE_PREFIX}${appearance}`;
}

function appearanceFromValue(value: string): AppearanceMode | undefined {
  const appearance = value.slice(APPEARANCE_VALUE_PREFIX.length);
  return APPEARANCE_MODES.find((candidate) => candidate === appearance);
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

function displayed(text: string, width: number): string {
  return truncateToWidth(text, Math.max(1, width), "");
}

function isPrintableInput(data: string): string | undefined {
  const kitty = decodeKittyPrintable(data);
  if (kitty !== undefined) return kitty;
  if (
    !data ||
    Array.from(data).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  ) {
    return undefined;
  }
  return data;
}

/** Searchable, reversible theme surface. Preview changes never persist before explicit acceptance. */
export class ThemeGalleryComponent extends Container {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };
  readonly cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => !this.settled,
    settle: () => this.cancel(),
  };

  private readonly options: ThemeGalleryOptions;
  private readonly entries: readonly ThemeGalleryEntry[];
  private readonly presentation: PresentationSelection;
  private readonly capabilities: TerminalPresentationCapabilities;
  private readonly initialTheme: string;
  private readonly initialAppearance: AppearanceMode;
  private query = "";
  private selectedTheme: string;
  private selectedValue: string;
  private appearance: AppearanceMode;
  private previewedSelection: string | undefined;
  private settled = false;
  private selectList: SelectList;
  /** Resolved preview themes per file name (never re-reads a theme per render). */
  private readonly previewCache = new Map<string, Theme | undefined>();

  constructor(options: ThemeGalleryOptions) {
    super();
    this.options = options;
    this.presentation = options.presentation ?? DEFAULT_PRESENTATION_SELECTION;
    this.capabilities = options.presentationCapabilities ?? DEFAULT_PRESENTATION_CAPABILITIES;
    this.entries = buildThemeGalleryEntries(
      options.availableThemes ?? getAvailableThemesWithPaths(),
      options.catalog,
    );
    this.initialTheme = themeIdentityName(options.currentTheme);
    this.initialAppearance = options.appearance ?? "system";
    this.appearance = this.initialAppearance;
    this.selectedTheme = this.entries.some((entry) => entry.name === this.initialTheme)
      ? this.initialTheme
      : (this.entries[0]?.name ?? this.initialTheme);
    this.selectedValue = this.selectedTheme;
    this.selectList = this.createSelectList();
  }

  getSelectList(): SelectList {
    return this.selectList;
  }

  getQuery(): string {
    return this.query;
  }

  getEntries(): readonly ThemeGalleryEntry[] {
    return searchThemeGallery(this.entries, this.query);
  }

  setQuery(query: string): void {
    if (this.settled || query === this.query) return;
    this.query = query;
    this.replaceSelectList(true);
  }

  override render(width: number, context?: RenderContext): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    const selected = this.selectedEntry();
    const selectionCue = presentationSemanticCues(
      this.presentation.font,
      this.capabilities,
    ).selection;
    const focusGlyph = resolvePresentationGlyph(this.presentation.font, "focus", this.capabilities);
    const search = this.query ? this.query : "all themes";
    const header = [
      theme.bold(theme.fg("accent", "theme gallery")),
      theme.fg("muted", `appearance ${this.appearance}`),
      theme.fg("muted", `search ${search}`),
    ];
    const listLines = this.selectList.render(safeWidth);
    // The selection tracks the previous query, so gate facts and preview on
    // the filtered result set: a zero-match query must show the empty state,
    // not the stale selected theme
    const hasMatches = this.getEntries().length > 0;
    const facts =
      hasMatches && selected
        ? [
            theme.fg("muted", `${focusGlyph} ${selected.label}  ${selected.family}`),
            theme.fg(
              "muted",
              `${selectionCue.text} cue ${selected.accessibility.nonColorCues.join(", ")}  ${selected.accessibility.contrast}`,
            ),
            theme.fg(
              "muted",
              `${this.presentation.contrast} contrast  ${selected.accessibility.colorVision}`,
            ),
          ]
        : [theme.fg("warning", "no themes match search")];
    const previewLines = hasMatches ? this.previewLines(safeWidth) : [];
    const footer = theme.fg("dim", "type search  up/down preview  enter apply  esc close");
    const lines = [...header, ...listLines, ...facts, ...previewLines, footer].map((line) =>
      displayed(line, safeWidth),
    );
    context?.publish({
      id: "theme-gallery-surface",
      column: 0,
      row: 0,
      width: Math.max(1, safeWidth),
      height: Math.max(1, lines.length),
      handlePointer: (intent) => this.handleSurfacePointer(intent),
    });
    if (context !== undefined) this.selectList.render(safeWidth, context.offset(header.length));
    return lines;
  }

  override invalidate(): void {
    this.selectList.invalidate();
  }

  private createSelectList(): SelectList {
    const entries = this.getEntries();
    const items: SelectItem[] = [
      ...(this.query
        ? []
        : APPEARANCE_MODES.map((appearance) => ({
            value: appearanceValue(appearance),
            label: `appearance: ${appearance}`,
            description:
              appearance === "system"
                ? "follow terminal appearance"
                : `keep the whole interface ${appearance}`,
          }))),
      ...entries.map((entry) => ({
        value: entry.name,
        label: entry.label,
        description: this.description(entry),
      })),
    ];
    const list = new SelectList(items, 6, getSelectListTheme(), {
      minPrimaryColumnWidth: 12,
      maxPrimaryColumnWidth: 28,
    });
    const selectedIndex = items.findIndex((item) => item.value === this.selectedValue);
    list.setSelectedIndex(selectedIndex === -1 ? 0 : selectedIndex);
    const selected = list.getSelectedItem();
    if (selected !== null) this.selectedValue = selected.value;
    list.onSelectionChange = (item) => this.handleListSelection(item.value);
    list.onSelect = (item) => this.accept(item.value);
    list.onCancel = () => this.cancel();
    return list;
  }

  private replaceSelectList(preview: boolean): void {
    this.selectList = this.createSelectList();
    if (preview) this.previewSelected();
  }

  private description(entry: ThemeGalleryEntry): string {
    return `${entry.family}; ${entry.accessibility.contrast}`;
  }

  private selectedEntry(): ThemeGalleryEntry | undefined {
    return this.entries.find((entry) => entry.name === this.selectedTheme);
  }

  /** Candidate files for the selected identity, preferred appearance first.
   *  Works without catalog metadata (family "unknown"): the dark file is
   *  tried, then the light file, so a light-only theme like parchment still
   *  previews when the pack metadata is not reachable. */
  private previewFilesFor(entry: ThemeGalleryEntry): string[] {
    const darkName = entry.name === "dark" ? "dark" : entry.name;
    const lightName = darkName.endsWith("-contrast")
      ? `${darkName.slice(0, -"-contrast".length)}-light-contrast`
      : darkName === "dark"
        ? "light"
        : `${darkName}-light`;
    switch (entry.family) {
      case "light":
        return [lightName, darkName];
      case "dark":
        return [darkName, lightName];
      case "neutral":
        return this.appearance === "light" ? [lightName, darkName] : [darkName, lightName];
      default:
        return [darkName, lightName];
    }
  }

  /** Resolve the selected identity to its loadable theme, cached per file. */
  private previewTheme(): Theme | undefined {
    const entry = this.selectedEntry();
    if (entry === undefined) return undefined;
    for (const file of this.previewFilesFor(entry)) {
      if (this.previewCache.has(file)) {
        const cached = this.previewCache.get(file);
        if (cached !== undefined) return cached;
        continue;
      }
      const resolved = getThemeByName(file);
      this.previewCache.set(file, resolved);
      if (resolved !== undefined) return resolved;
    }
    return undefined;
  }

  /**
   * Codex-style palette sample rendered in the target theme's own roles: a
   * swatch row, a syntax-colored code line, and a status/selection strip. The
   * sampled roles mirror the gallery catalog's previewFixture regions, so the
   * fixture metadata a theme pack carries finally has a visible rendering.
   */
  private previewLines(width: number): string[] {
    if (width < 44) return [];
    const preview = this.previewTheme();
    if (preview === undefined) return [];
    const entry = this.selectedEntry();
    if (entry === undefined) return [];
    return [
      `${preview.fg("muted", "preview ")}${preview.fg("success", "██")}${preview.fg(
        "warning",
        "██",
      )}${preview.fg("error", "██")}${preview.fg("muted", "██")}${preview.fg(
        "dim",
        "██",
      )}${preview.fg("accent", "██")}${preview.fg("text", "██")}  ${preview.fg("text", "Aa")}`,
      `${preview.fg("syntaxKeyword", "const")} ${preview.fg("syntaxVariable", "theme")} ${preview.fg(
        "syntaxOperator",
        "=",
      )} ${preview.fg("syntaxString", `"${entry.name}"`)}${preview.fg(
        "syntaxPunctuation",
        ";",
      )}  ${preview.fg("syntaxComment", "// palette")}`,
      `${preview.fg("mdHeading", "sample")} ${preview.fg("success", "ok")} ${preview.fg(
        "warning",
        "warn",
      )} ${preview.fg("error", "err")} ${preview.fg("toolDiffAdded", "+1")} ${preview.fg(
        "toolDiffRemoved",
        "-1",
      )}  ${preview.bg("selectedBg", ` ${entry.label} `)}`,
    ];
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type !== "key") return;
    this.handleInput(event.data);
  }

  handleInput(data: string): void {
    if (this.settled) return;
    const keybindings = getKeybindings();
    if (keybindings.matches(data, "tui.select.cancel")) {
      this.cancel();
      return;
    }
    if (
      keybindings.matches(data, "tui.select.up") ||
      keybindings.matches(data, "tui.select.down") ||
      keybindings.matches(data, "tui.select.confirm") ||
      data === "\n"
    ) {
      this.selectList.handleInput(data);
      return;
    }
    if (keybindings.matches(data, "tui.editor.deleteCharBackward")) {
      const characters = Array.from(this.query);
      characters.pop();
      this.setQuery(characters.join(""));
      return;
    }
    const printable = isPrintableInput(data);
    if (printable !== undefined) this.setQuery(this.query + printable);
  }

  private handleSurfacePointer(intent: PointerIntent): void {
    if (intent.kind === "dismiss") this.cancel();
  }

  private previewSelected(): void {
    const selected = this.selectList.getSelectedItem();
    if (selected !== null) this.handleListSelection(selected.value);
  }

  private handleListSelection(value: string): void {
    this.selectedValue = value;
    const appearance = appearanceFromValue(value);
    if (appearance !== undefined) {
      this.appearance = appearance;
      this.preview(this.selectedTheme);
      return;
    }
    this.selectedTheme = value;
    this.preview(value);
  }

  private preview(themeName: string): void {
    const selection = `${themeName}\u0000${this.appearance}`;
    if (this.settled || this.previewedSelection === selection) return;
    this.selectedTheme = themeName;
    this.previewedSelection = selection;
    this.options.onPreview(themeName, this.appearance);
  }

  private accept(value: string): void {
    if (this.settled) return;
    const appearance = appearanceFromValue(value);
    if (appearance !== undefined) {
      this.appearance = appearance;
    } else {
      this.selectedTheme = value;
    }
    this.settled = true;
    this.options.onSelect(this.selectedTheme, this.appearance);
  }

  private cancel(): void {
    if (this.settled) return;
    this.settled = true;
    if (
      this.previewedSelection !== undefined &&
      this.previewedSelection !== `${this.initialTheme}\u0000${this.initialAppearance}`
    ) {
      this.options.onPreview(this.initialTheme, this.initialAppearance);
    }
    this.options.onCancel();
  }
}
