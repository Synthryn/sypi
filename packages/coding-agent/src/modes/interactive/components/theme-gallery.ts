import {
  type CancelClaim,
  type Component,
  type PointerIntent,
  type PointerPolicy,
  type RenderContext,
  type RenderedRegion,
  type TuiInputLayer,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import { SearchablePicker } from "../../../core/tui/searchable-picker.ts";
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
import {
  buildThemeGalleryEntries,
  searchThemeGallery,
  type ThemeGalleryCatalog,
  type ThemeGalleryEntry,
} from "./theme-gallery-data.ts";
export {
  buildThemeGalleryEntries,
  parseThemeGalleryCatalog,
  readThemeGalleryCatalog,
  searchThemeGallery,
  type ThemeGalleryCatalog,
  type ThemeGalleryCatalogTheme,
  type ThemeGalleryEntry,
} from "./theme-gallery-data.ts";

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
const DARK_APPEARANCE: AppearanceMode = "dark";

function displayed(text: string, width: number): string {
  return truncateToWidth(text, Math.max(1, width), "");
}

/** Searchable, reversible theme surface. Preview changes never persist before explicit acceptance. */
export class ThemeGalleryComponent implements Component {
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
  private selectedTheme: string;
  private previewedSelection: string | undefined;
  private settled = false;
  private picker: SearchablePicker<ThemeGalleryEntry>;
  private readonly layer: TuiInputLayer;
  /** Resolved preview themes per file name (never re-reads a theme per render). */
  private readonly previewCache = new Map<string, Theme | undefined>();

  constructor(options: ThemeGalleryOptions) {
    this.options = options;
    this.presentation = options.presentation ?? DEFAULT_PRESENTATION_SELECTION;
    this.capabilities = options.presentationCapabilities ?? DEFAULT_PRESENTATION_CAPABILITIES;
    this.entries = buildThemeGalleryEntries(
      options.availableThemes ?? getAvailableThemesWithPaths(),
      options.catalog,
    );
    this.initialTheme = themeIdentityName(options.currentTheme);
    this.selectedTheme = this.entries.some((entry) => entry.name === this.initialTheme)
      ? this.initialTheme
      : (this.entries[0]?.name ?? this.initialTheme);
    this.picker = this.createPicker();
    this.layer = {
      pointerPolicy: this.picker.inputLayer.pointerPolicy,
      handleInput: (event): void => {
        if (event.type === "key") this.handleInput(event.data);
        else this.picker.inputLayer.handleInput(event);
      },
    };
  }

  get inputLayer(): TuiInputLayer {
    return this.layer;
  }

  get pointerPolicy(): PointerPolicy {
    return this.picker.pointerPolicy;
  }

  getSelectList(): SearchablePicker<ThemeGalleryEntry> {
    return this.picker;
  }

  getQuery(): string {
    return this.picker.getQuery();
  }

  getEntries(): readonly ThemeGalleryEntry[] {
    return searchThemeGallery(this.entries, this.getQuery());
  }

  setQuery(query: string): void {
    if (this.settled || query === this.getQuery()) return;
    this.picker.setQuery(query);
    this.replacePicker(this.picker.getQuery());
    this.previewSelected();
  }

  render(width: number, context?: RenderContext): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    const selected = this.selectedEntry();
    const selectionCue = presentationSemanticCues(
      this.presentation.font,
      this.capabilities,
    ).selection;
    const focusGlyph = resolvePresentationGlyph(this.presentation.font, "focus", this.capabilities);
    const header = [
      theme.bold(theme.fg("accent", "theme gallery")),
      theme.fg("muted", "shared canvas"),
    ];
    const listRegions: RenderedRegion[] = [];
    const listContext =
      context === undefined
        ? undefined
        : (() => {
            const capture = (rowOffset: number, columnOffset: number): RenderContext => ({
              publish: (region): void => {
                listRegions.push({
                  ...region,
                  row: rowOffset + region.row,
                  column: columnOffset + region.column,
                });
              },
              offset: (rows, columns = 0): RenderContext =>
                capture(rowOffset + rows, columnOffset + columns),
            });
            return capture(header.length, 0);
          })();
    const listLines = this.picker.render(safeWidth, listContext);
    // The selection tracks the previous query, so gate facts and preview on
    // the filtered result set: a zero-match query must show the empty state,
    // not the stale selected theme
    const hasMatches = this.picker.getSelection() !== undefined;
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
        : [theme.fg("muted", "no themes match search")];
    const previewLines = hasMatches ? this.previewLines(safeWidth) : [];
    const footer = theme.fg(
      "dim",
      "type search  up/down/wheel preview  enter/click apply  esc close",
    );
    const lines = [...header, ...listLines, ...facts, ...previewLines, footer].map((line) =>
      displayed(line, safeWidth),
    );
    context?.publish({
      id: "theme-gallery-surface",
      column: 0,
      row: 0,
      width: Math.max(1, safeWidth),
      height: Math.max(1, lines.length),
      clickOnly: true,
      handlePointer: (intent) => this.handleSurfacePointer(intent),
    });
    if (context !== undefined) {
      for (const region of listRegions) context.publish(region);
    }
    return lines;
  }

  invalidate(): void {
    this.picker.invalidate();
  }

  dispose(): void {
    this.picker.dispose();
  }

  private createPicker(query = ""): SearchablePicker<ThemeGalleryEntry> {
    const entries = searchThemeGallery(this.entries, query);
    const selectedIndex = entries.findIndex((entry) => entry.name === this.selectedTheme);
    return new SearchablePicker<ThemeGalleryEntry>({
      items: entries.map((entry) => ({
        value: entry,
        label: entry.label,
        description: this.description(entry),
      })),
      selectedIndex: selectedIndex < 0 ? 0 : selectedIndex,
      initialQuery: query,
      theme: getSelectListTheme(),
      layout: {
        minPrimaryColumnWidth: 12,
        maxPrimaryColumnWidth: 28,
        regionIdPrefix: "select-item",
      },
      maxVisibleRows: 6,
      legend: false,
      noMatches: "no themes match search",
      searchText: () => query,
      onSelectionChange: ({ value }): void => this.handleListSelection(value.name),
      onSelect: ({ value }): void => this.accept(value.name),
      onCancel: (): void => this.cancel(),
    });
  }

  private replacePicker(query: string): void {
    const previous = this.picker;
    this.picker = this.createPicker(query);
    previous.dispose();
  }

  private description(entry: ThemeGalleryEntry): string {
    return `${entry.family}; ${entry.accessibility.contrast}`;
  }

  private selectedEntry(): ThemeGalleryEntry | undefined {
    return this.entries.find((entry) => entry.name === this.selectedTheme);
  }

  /** Resolve the selected identity to its one dark runtime file. */
  private previewFilesFor(entry: ThemeGalleryEntry): string[] {
    return [entry.name];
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

  handleInput(data: string): void {
    if (this.settled) return;
    const previousQuery = this.getQuery();
    this.picker.handleInput(data);
    const nextQuery = this.getQuery();
    if (nextQuery !== previousQuery) {
      this.replacePicker(nextQuery);
      this.previewSelected();
    }
  }

  private handleSurfacePointer(intent: PointerIntent): void {
    if (intent.kind === "dismiss") this.cancel();
  }

  private previewSelected(): void {
    const selected = this.picker.getSelection();
    if (selected !== undefined) this.handleListSelection(selected.value.name);
  }

  private handleListSelection(value: string): void {
    this.selectedTheme = value;
    this.preview(value);
  }

  private preview(themeName: string): void {
    const selection = `${themeName}\u0000${DARK_APPEARANCE}`;
    if (this.settled || this.previewedSelection === selection) return;
    this.selectedTheme = themeName;
    this.previewedSelection = selection;
    this.options.onPreview(themeName, DARK_APPEARANCE);
  }

  private accept(value: string): void {
    if (this.settled) return;
    this.selectedTheme = value;
    this.settled = true;
    this.options.onSelect(this.selectedTheme, DARK_APPEARANCE);
  }

  private cancel(): void {
    if (this.settled) return;
    this.settled = true;
    if (
      this.previewedSelection !== undefined &&
      this.previewedSelection !== `${this.initialTheme}\u0000${DARK_APPEARANCE}`
    ) {
      this.options.onPreview(this.initialTheme, DARK_APPEARANCE);
    }
    this.options.onCancel();
  }
}
