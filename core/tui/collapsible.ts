/**
 * jardopi-core/tui/collapsible — per-item expandable sections (components
 * tier).
 *
 * The pain this retires: a single global ctrl+O expanded every card at once.
 * Here each `Collapsible` owns its own `expanded` bool, and a `FocusRing` lets a
 * surface cycle focus across its collapsibles (j/k, tab) and toggle only the
 * focused one (enter/o) — so expanding one detail no longer unfurls the whole
 * screen. The global signal stays a fallback: `a` (a single reachable key for
 * mobile, where chords need an accessory bar) or ctrl+O (the power-user chord),
 * or `setAllExpanded`, expands or collapses every item together.
 *
 * A collapsible declares its content and never touches expansion state itself:
 * a `header` row always shows, a `summary` shows only while collapsed (the
 * error line kept visible), and `detail(width)` builds the full payload shown
 * only while expanded. Focus is drawn by colouring the caret (bright when
 * focused, dim otherwise) — width-stable, so the header never shifts — and the
 * ring prints a plain-language key legend beneath its items. Input is handled
 * through `tuiComponent`'s `handleInput` seam via `focusRingComponent`.
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Fg } from "../card.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";
import { tuiComponent, type TuiComponent } from "./component.ts";
import { renderSpans, span, type StyledText } from "./span.ts";

// Raw key sequences a mounted component receives through `handleInput`.
const KEY_UP = "\u001b[A";
const KEY_DOWN = "\u001b[B";
const KEY_TAB = "\t";
const KEY_BACKTAB = "\u001b[Z"; // shift+tab
const KEY_ENTER = "\r";
const KEY_CTRL_O = "\u000f"; // ctrl+O — the global expand-all chord (power path).
// `a` (all) — a single reachable key for expand-all, so mobile terminals whose
// Ctrl/Alt live behind an accessory bar still get the global toggle. Free of the
// ring's nav keys (j/k/o/enter/tab/arrows). Both this and ctrl+O stay live.
const KEY_ALL = "a";

// Nerd Font caret glyphs (FontAwesome private-use; the terminal is NF-patched).
// Geometric-shape triangles are banned by the glyph gate, so the expand
// indicator is a caret glyph, not a shape.
const CARET_COLLAPSED = "\u{f0da}"; // fa caret-right
const CARET_EXPANDED = "\u{f0d7}"; // fa caret-down

/** Theme role a focused caret is painted in when none is given. */
const DEFAULT_FOCUS_ROLE: ThemeColor = "accent";

/** Plain-language key legend shown beneath a ring's items. */
const DEFAULT_LEGEND = "j/k move · enter expand · a all";

/** Content of one collapsible section — the extension declares this, never state. */
export interface CollapsibleSpec {
  /** Always-visible header row. */
  readonly header: StyledText;
  /** Lines shown only while collapsed (e.g. an error summary). */
  readonly summary?: readonly StyledText[];
  /** Full payload built at the inner width, shown only while expanded. */
  readonly detail: (width: number) => readonly StyledText[];
  /** Theme colouring function (`theme.fg`, or a test double). */
  readonly fg: Fg;
  /** Theme role for the caret when this item is focused (default `accent`). */
  readonly focusRole?: ThemeColor;
}

/** Fit one already-painted line to at most `width` columns (ANSI/wide-aware). */
function fit(line: string, width: number): string {
  if (width <= 0) return "";
  return visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…");
}

/**
 * One expandable section owning its own expansion state. `render` draws the
 * header (caret bright when `focused`), then either the collapsed summary or
 * the expanded detail, every line fitted to `width`.
 */
export class Collapsible {
  private readonly spec: CollapsibleSpec;
  private expandedState: boolean;

  constructor(spec: CollapsibleSpec, expanded = false) {
    this.spec = spec;
    this.expandedState = expanded;
  }

  /** Whether this section is currently expanded. */
  get expanded(): boolean {
    return this.expandedState;
  }

  /** Set the expansion state directly (the global-signal path). */
  setExpanded(value: boolean): void {
    this.expandedState = value;
  }

  /** Flip the expansion state (the focused-toggle path). */
  toggle(): void {
    this.expandedState = !this.expandedState;
  }

  /** Lines for this section at `width`; the caret is bright when `focused`. */
  render(width: number, focused: boolean): string[] {
    const { fg, header } = this.spec;
    const caret = this.expandedState ? CARET_EXPANDED : CARET_COLLAPSED;
    const caretRole: ThemeColor = focused ? (this.spec.focusRole ?? DEFAULT_FOCUS_ROLE) : "dim";
    const lines = [fit(renderSpans([span(caretRole, `${caret} `), header], fg), width)];
    const inner = Math.max(1, width - 2);
    const body = this.expandedState ? this.spec.detail(inner) : (this.spec.summary ?? []);
    for (const raw of body) {
      lines.push(fit(renderSpans([span("dim", "  "), raw], fg), width));
    }
    return lines;
  }
}

/** Ring-level chrome: the legend fg and its text. */
export interface FocusRingOptions {
  /** Theme colouring function for the legend row. */
  readonly fg: Fg;
  /** Override the default key legend text. */
  readonly legend?: string;
  /** Show the legend row beneath the items (default true). */
  readonly showLegend?: boolean;
}

/**
 * A focus cursor over a set of `Collapsible`s. Cycles focus (j/k, tab/backtab,
 * arrows), toggles only the focused item (enter/o), and keeps the global
 * expand-all reachable (`a` single-key, ctrl+O chord, or `setAllExpanded`).
 * `render` draws every
 * item plus a trailing legend row; `stateHash` fingerprints focus + expansion
 * so a mounting `tuiComponent` rebuilds after input.
 */
export class FocusRing {
  private readonly items: readonly Collapsible[];
  private readonly fg: Fg;
  private readonly legend: string;
  private readonly showLegend: boolean;
  private focus: number;

  constructor(items: readonly Collapsible[], options: FocusRingOptions) {
    this.items = items;
    this.fg = options.fg;
    this.legend = options.legend ?? DEFAULT_LEGEND;
    this.showLegend = options.showLegend ?? true;
    this.focus = items.length > 0 ? 0 : -1;
  }

  /** Index of the focused item, or -1 when the ring is empty. */
  get focusedIndex(): number {
    return this.focus;
  }

  /** The focused item, or undefined when the ring is empty. */
  get focused(): Collapsible | undefined {
    return this.focus >= 0 ? this.items[this.focus] : undefined;
  }

  /** Move focus to the next item, wrapping. */
  focusNext(): void {
    if (this.items.length > 0) this.focus = (this.focus + 1) % this.items.length;
  }

  /** Move focus to the previous item, wrapping. */
  focusPrev(): void {
    if (this.items.length > 0) {
      this.focus = (this.focus - 1 + this.items.length) % this.items.length;
    }
  }

  /** Toggle only the focused item. */
  toggleFocused(): void {
    this.focused?.toggle();
  }

  /** Set every item's expansion state (the global-signal path). */
  setAllExpanded(value: boolean): void {
    for (const item of this.items) item.setExpanded(value);
  }

  /**
   * Route one key. Returns whether it was consumed so a host can fall through
   * to its own bindings on anything the ring ignores.
   */
  handleInput(data: string): boolean {
    switch (data) {
      case KEY_DOWN:
      case KEY_TAB:
      case "j":
        this.focusNext();
        return true;
      case KEY_UP:
      case KEY_BACKTAB:
      case "k":
        this.focusPrev();
        return true;
      case KEY_ENTER:
      case "o":
        this.toggleFocused();
        return true;
      case KEY_ALL:
      case KEY_CTRL_O:
        // Global toggle: expand all if any is collapsed, else collapse all.
        // `a` is the reachable single-key path; ctrl+O stays as the chord.
        this.setAllExpanded(this.items.some((item) => !item.expanded));
        return true;
      default:
        return false;
    }
  }

  /** Cheap fingerprint of focus + per-item expansion for the render memo. */
  stateHash(): string {
    return `${this.focus}:${this.items.map((item) => (item.expanded ? "1" : "0")).join("")}`;
  }

  /** All item lines followed by the legend row (a `LineBuilder`). */
  render(width: number): string[] {
    const out: string[] = [];
    this.items.forEach((item, i) => {
      out.push(...item.render(width, i === this.focus));
    });
    if (this.showLegend && this.items.length > 0) {
      out.push(fit(renderSpans(span("dim", this.legend), this.fg), width));
    }
    return out;
  }
}

/**
 * Mount a `FocusRing` as a width-safe component: input flows through
 * `tuiComponent`'s `handleInput` seam, and the (width, state-hash) memo
 * rebuilds after every key that changes focus or expansion.
 */
export function focusRingComponent(ring: FocusRing): TuiComponent {
  return tuiComponent({
    build: (width) => ring.render(width),
    stateHash: () => ring.stateHash(),
    handleInput: (data) => {
      ring.handleInput(data);
    },
  });
}
