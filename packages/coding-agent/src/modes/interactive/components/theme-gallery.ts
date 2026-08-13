import {
  type CancelClaim,
  Container,
  decodeKittyPrintable,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  SelectList,
  type SelectItem,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
} from "@synthryn/sypi-tui";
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
  private query = "";
  private selectedTheme: string;
  private selectedValue: string;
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
      theme.fg("muted", "shared canvas"),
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
    const items: SelectItem[] = entries.map((entry) => ({
      value: entry.name,
      label: entry.label,
      description: this.description(entry),
    }));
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
