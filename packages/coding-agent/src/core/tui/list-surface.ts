/**
 * sypi-core/tui/shell/surface — the one list-shaped surface every board,
 * picker and transcript is built from.
 *
 * It owns a binding table, a focus cursor and the row map its own render
 * produced, so a pointer is placed by asking what was actually drawn rather
 * than by re-deriving geometry that the renderer might have collapsed. That is
 * what makes click-to-open exact under carded density, where one entry occupies
 * a variable number of rows.
 *
 * `apply` is the single entry point for both devices — nothing here branches on
 * `intent.source`. Expansion follows focus, so hovering and stepping open the
 * same entry, and a pointer's pin is a click on the entry's header rule.
 */
import { type Density, densityMetrics, effectiveDensity } from "./density.ts";
import type { ThemeColor } from "../../modes/interactive/theme/theme.ts";
import { fitLine } from "./layout.ts";
import { card } from "./card.ts";
import {
  type Binding,
  BindingTable,
  type Intent,
  type PointerForm,
  type PointerHit,
  STANDARD_BINDINGS,
} from "./list-surface-event.ts";
import { FocusCursor, type FocusLayer, type PointerPolicy } from "./list-surface-focus.ts";
import type { LineBuilder } from "./component.ts";
import { legendText } from "./list-surface-legend.ts";
import {
  adaptLegacyStyledText,
  renderStyledText,
  span,
  type Foreground,
  type LegacyStyledText,
  type StyledText,
} from "./span.ts";

// Nerd Font caret glyphs (FontAwesome private use) — geometric triangles are
// banned by the glyph gate, so the expansion mark is a caret.
const CARET_COLLAPSED = "\u{f0da}";
const CARET_EXPANDED = "\u{f0d7}";

const FOCUS_ROLE: ThemeColor = "accent";

/** Visible rows a surface windows to when the caller states no budget. */
export const DEFAULT_SURFACE_ROWS = 12;

/** Pointer forms a `click`-only layer drops, mirroring the router's own policy. */
const MOTION_FORMS: ReadonlySet<PointerForm> = new Set(["wheel", "hover"]);

/** One row of a surface, as its owner and the zone the pointer would land in. */
interface RowOwner {
  readonly index: number | undefined;
  readonly header: boolean;
}

/** A row belonging to no entry — chrome the pointer may land on harmlessly. */
const NO_OWNER: RowOwner = { index: undefined, header: false };

/**
 * One entry. `detail` is built lazily at the inner width so a collapsed entry
 * never pays for a payload nobody is looking at.
 */
export interface SurfaceItem {
  readonly header: StyledText;
  /** Rows shown only while collapsed. */
  readonly summary?: readonly StyledText[];
  /** Rows shown only while expanded, built at the inner width. */
  readonly detail?: (width: number) => readonly StyledText[];
  /** Footer hint on a framed entry's bottom rule. */
  readonly hint?: string;
}

/** Root-shaped input accepted during the renderer absorption. */
export interface LegacySurfaceItem {
  readonly header: LegacyStyledText;
  readonly summary?: readonly LegacyStyledText[];
  readonly detail?: (width: number) => readonly LegacyStyledText[];
  readonly hint?: string;
}

/** Adapt root-shaped rows at the package boundary without repainting them. */
export function adaptLegacySurfaceItem(item: LegacySurfaceItem): SurfaceItem {
  return {
    header: adaptLegacyStyledText(item.header),
    ...(item.summary === undefined ? {} : { summary: item.summary.map(adaptLegacyStyledText) }),
    ...(item.detail === undefined
      ? {}
      : {
          detail: (width: number): readonly StyledText[] =>
            item.detail?.(width).map(adaptLegacyStyledText) ?? [],
        }),
    ...(item.hint === undefined ? {} : { hint: item.hint }),
  };
}

export interface ListSurfaceOptions {
  /** Layer id — appears in a dropped-intent reason, so name it as a user would. */
  readonly id: string;
  readonly pointer: PointerPolicy;
  readonly fg: Foreground;
  /** Shown in place of the list when there are no entries. */
  readonly emptyState: StyledText;
  readonly bindings?: readonly Binding[];
  readonly density?: Density;
  /** Share a cursor with another surface over the same entries (see the transcript). */
  readonly cursor?: FocusCursor;
  /** Visible rows before the surface windows (default {@link DEFAULT_SURFACE_ROWS}). */
  readonly budget?: number;
  /** Draw the generated legend row (default true). */
  readonly showLegend?: boolean;
  readonly onActivate?: (index: number) => void;
  readonly onCancel?: () => void;
}

/** Clamp a scroll offset so a stored one survives the list shrinking. */
function clampOffset(offset: number, total: number, budget: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.min(Math.max(0, Math.floor(offset)), Math.max(0, total - budget));
}

/** Shift `offset` the least distance that keeps `row` inside the window. */
function follow(offset: number, row: number, total: number, budget: number): number {
  let top = Number.isFinite(offset) ? Math.floor(offset) : 0;
  if (row < top) top = row;
  else if (row >= top + budget) top = row - budget + 1;
  return clampOffset(top, total, budget);
}

/**
 * A list-shaped surface: entries, a cursor over them, and the bindings both
 * devices decode through. Construct one per surface; mount it through the
 * shell host, which pushes {@link layer} and arms mouse tracking from its
 * pointer policy.
 */
export class ListSurface {
  readonly layer: FocusLayer;
  readonly table: BindingTable;
  readonly cursor: FocusCursor;

  private items: readonly SurfaceItem[] = [];
  private readonly options: ListSurfaceOptions;
  private readonly bindings: readonly Binding[];
  private readonly advertisedBindings: readonly Binding[];
  private legendCache: { readonly width: number; readonly text: string } | undefined;
  private offset = 0;
  /** Bumped on every {@link setItems}. The render memo keys on
   *  {@link stateHash}, and swapping the entries for a different list of the
   *  same length changes nothing else in that key — the memo would then serve
   *  the previous list's painted rows. */
  private generation = 0;
  /** Row map of the last render, windowed exactly as the caller saw it. */
  private rows: readonly RowOwner[] = [];

  constructor(options: ListSurfaceOptions) {
    this.options = options;
    this.bindings = options.bindings ?? STANDARD_BINDINGS;
    this.table = new BindingTable(this.bindings);
    this.layer = { id: options.id, pointer: options.pointer };
    this.cursor = options.cursor ?? new FocusCursor(0);
    this.advertisedBindings = this.advertised();
  }

  get count(): number {
    return this.items.length;
  }

  get canCancel(): boolean {
    return this.options.onCancel !== undefined;
  }

  cancel(): boolean {
    if (this.options.onCancel === undefined) return false;
    this.options.onCancel();
    return true;
  }

  /** Replace the entries, keeping the cursor inside the new list. */
  setItems(items: readonly SurfaceItem[]): void {
    this.items = items;
    this.generation += 1;
    this.cursor.setCount(items.length);
  }

  /**
   * Apply one decoded intent. Returns true when the surface changed and owes a
   * repaint. Activation and dismissal are reported to the caller's callbacks;
   * everything else is cursor movement, which the cursor owns.
   */
  apply(intent: Intent): boolean {
    if (intent.kind === "cancel") {
      this.options.onCancel?.();
      return true;
    }
    const moved = this.cursor.apply(intent);
    if (intent.kind === "activate") {
      const index = intent.index ?? this.cursor.index;
      if (index >= 0 && index < this.items.length) this.options.onActivate?.(index);
      return true;
    }
    return moved || intent.kind === "pin";
  }

  /**
   * Where a frame-local row landed. Rows the last render gave to no entry
   * report no index rather than `outside`, so a click on a surface's own
   * chrome is ignored instead of dismissing it.
   */
  hitTest(row: number): PointerHit {
    if (row < 0 || row >= this.rows.length) return { index: undefined, zone: "outside" };
    const owner = this.rows[row] ?? NO_OWNER;
    if (owner.index === undefined) return { index: undefined, zone: "item" };
    // A header click pins only where the table declares a `chrome` form;
    // otherwise every row of an entry activates it.
    const chrome = owner.header && this.table.claims("chrome");
    return { index: owner.index, zone: chrome ? "chrome" : "item" };
  }

  /**
   * The legend this surface advertises at `width`, generated from its table and
   * then narrowed to what its layer will actually deliver — a surface whose
   * policy drops pointer input must not advertise a wheel it will ignore.
   */
  legend(width: number): string {
    if (this.legendCache?.width === width) return this.legendCache.text;
    const text = legendText(this.advertisedBindings, width);
    this.legendCache = { width, text };
    return text;
  }

  /**
   * Capabilities reachable by one device only — non-empty means incomplete.
   * Measured on the full table, not the policy-narrowed legend: a `none` layer
   * still implements both forms, its host just does not deliver one of them.
   */
  gaps(): readonly string[] {
    return this.table.gaps();
  }

  /** The surface as a `LineBuilder`, for composition or a `tuiComponent` mount. */
  builder(): LineBuilder {
    return (width) => this.render(width);
  }

  /** Cheap fingerprint for a render memo: cursor, pins, offset, entry generation. */
  stateHash(): string {
    return `${this.cursor.index}:${this.cursor.pins().join(",")}:${this.offset}:${this.generation}`;
  }

  render(width: number): string[] {
    const w = Math.max(1, Math.floor(width));
    const legend = this.legendRows(w);
    const budget = Math.max(1, (this.options.budget ?? DEFAULT_SURFACE_ROWS) - legend.length);
    if (this.items.length === 0) {
      this.rows = [];
      return [...this.emptyRows(w), ...legend];
    }
    const composed = this.compose(w);
    const cursorRow = composed.rows.findIndex((owner) => owner.index === this.cursor.index);
    this.offset = follow(this.offset, Math.max(0, cursorRow), composed.lines.length, budget);
    const end = this.offset + budget;
    this.rows = composed.rows.slice(this.offset, end);
    return [...composed.lines.slice(this.offset, end), ...legend];
  }

  /** The bindings as this layer's policy will honour them (see {@link legend}). */
  private advertised(): readonly Binding[] {
    const { pointer } = this.layer;
    if (pointer === "full") return this.bindings;
    return this.bindings.map((binding) => {
      const kept = pointer === "none" ? [] : binding.pointers.filter((f) => !MOTION_FORMS.has(f));
      if (kept.length === binding.pointers.length) return binding;
      return {
        ...binding,
        pointers: kept,
        pointerHint: kept.length === 0 ? "" : binding.pointerHint,
      };
    });
  }

  private legendRows(width: number): string[] {
    if (this.options.showLegend === false) return [];
    const text = this.legend(width);
    return text === "" ? [] : [this.options.fg("dim", text)];
  }

  /** The empty state, or no row at all when a caller deliberately supplied none. */
  private emptyRows(width: number): string[] {
    const text = fitLine(
      renderStyledText(this.options.emptyState, {
        fg: this.options.fg,
        bg: (_role, value) => value,
      }),
      width,
    );
    return text === "" ? [] : [text];
  }

  /** Build every entry's lines plus the row map they occupy, unwindowed. */
  private compose(width: number): { lines: string[]; rows: RowOwner[] } {
    const density = effectiveDensity(this.options.density ?? "carded", width);
    const metrics = densityMetrics(density);
    const lines: string[] = [];
    const rows: RowOwner[] = [];
    this.items.forEach((item, index) => {
      if (index > 0) {
        for (let i = 0; i < metrics.gapRows; i++) {
          lines.push("");
          rows.push(NO_OWNER);
        }
      }
      const built = metrics.framed
        ? this.framedItem(item, index, width)
        : this.plainItem(item, index, width, metrics.inset);
      built.forEach((line, row) => {
        lines.push(line);
        rows.push({ index, header: row === 0 });
      });
    });
    return { lines, rows };
  }

  /** The body an entry shows in its current state: detail when open, else summary. */
  private body(item: SurfaceItem, index: number, inner: number): readonly StyledText[] {
    if (!this.cursor.isExpanded(index)) return item.summary ?? [];
    return item.detail?.(inner) ?? item.summary ?? [];
  }

  private caret(index: number): StyledText {
    const glyph = this.cursor.isExpanded(index) ? CARET_EXPANDED : CARET_COLLAPSED;
    return span(index === this.cursor.index ? FOCUS_ROLE : "dim", `${glyph} `);
  }

  private framedItem(item: SurfaceItem, index: number, width: number): string[] {
    const { fg } = this.options;
    const inner = Math.max(1, width - 4);
    return card({
      title: [this.caret(index), item.header],
      body: this.body(item, index, inner),
      theme: { fg, bg: (_role, value) => value },
      ...(item.hint !== undefined ? { hint: item.hint } : {}),
    })(width);
  }

  private plainItem(item: SurfaceItem, index: number, width: number, inset: number): string[] {
    const { fg } = this.options;
    const inner = Math.max(1, width - inset);
    const lead = " ".repeat(inset);
    const head = fitLine(
      renderStyledText([this.caret(index), item.header], { fg, bg: (_role, value) => value }),
      width,
    );
    return [
      head,
      ...this.body(item, index, inner).map((row) =>
        fitLine(lead + renderStyledText(row, { fg, bg: (_role, value) => value }), width),
      ),
    ];
  }
}
