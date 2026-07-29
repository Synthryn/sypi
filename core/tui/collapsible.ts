/**
 * sypi-core/tui/collapsible — per-item expandable sections. Each owns its
 * own `expanded` bool, so expanding one no longer unfurls every card; a
 * `FocusRing` cycles/toggles focus, with a global expand-all fallback.
 *
 * The ring runs on the shared event model: one binding table, both decoders,
 * and a legend generated from that table, so it cannot advertise a key it does
 * not accept or accept a gesture it never advertises.
 */
import type { ThemeColor } from "@synthryn/sypi-coding-agent";
import type { Fg } from "../card.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";
import { tuiComponent, type TuiComponent } from "./component.ts";
import { type Binding, BindingTable, type Intent, type PointerHit } from "./event.ts";
import { FocusCursor } from "./focus.ts";
import { legendText } from "./legend.ts";
import type { SgrMouseEvent } from "./mouse.ts";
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

const DEFAULT_FOCUS_ROLE: ThemeColor = "accent";

/** Step the focused section. Arrows, vi keys and tab all mean the same thing. */
const RING_CURSOR: Binding = {
  kind: "move",
  capability: "cursor",
  keys: [
    [KEY_UP, -1],
    [KEY_DOWN, 1],
    ["k", -1],
    ["j", 1],
    [KEY_BACKTAB, -1],
    [KEY_TAB, 1],
  ],
  keyHint: "j/k",
  pointers: ["wheel", "hover"],
  pointerHint: "wheel",
  action: "move",
};

/** Expand or collapse the focused section. */
const RING_EXPAND: Binding = {
  kind: "activate",
  capability: "commit",
  keys: [
    [KEY_ENTER, 0],
    ["o", 0],
  ],
  keyHint: "enter",
  pointers: ["click"],
  pointerHint: "click",
  action: "expand",
};

/**
 * Expand or collapse everything. The pointer's granularity is one section at a
 * time — a click on a header names that section — so the hint stays empty and
 * the legend reads as the single-key affordance it is.
 */
const RING_ALL: Binding = {
  kind: "pin",
  capability: "pin",
  keys: [
    [KEY_ALL, 0],
    [KEY_CTRL_O, 0],
  ],
  keyHint: "a",
  pointers: ["chrome"],
  pointerHint: "",
  action: "all",
};

/** The ring's accepted inputs — the one source for its decoders and its legend. */
export const RING_BINDINGS: readonly Binding[] = [RING_CURSOR, RING_EXPAND, RING_ALL];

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

  get expanded(): boolean {
    return this.expandedState;
  }

  setExpanded(value: boolean): void {
    this.expandedState = value;
  }

  toggle(): void {
    this.expandedState = !this.expandedState;
  }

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

export interface FocusRingOptions {
  /** Theme colouring function for the legend row. */
  readonly fg: Fg;
  /** Override the default key legend text. */
  readonly legend?: string;
  /** Show the legend row beneath the items (default true). */
  readonly showLegend?: boolean;
}

/**
 * A focus cursor over a set of `Collapsible`s: cycles focus, toggles only the
 * focused item, and keeps the global expand-all reachable. Both devices decode
 * through {@link RING_BINDINGS} into the same intents, so nothing here branches
 * on which one moved focus. `stateHash` fingerprints focus + expansion so a
 * mounting `tuiComponent` rebuilds.
 */
export class FocusRing {
  private readonly items: readonly Collapsible[];
  private readonly fg: Fg;
  private readonly legendOverride: string | undefined;
  private readonly showLegend: boolean;
  private readonly cursor: FocusCursor;
  private readonly table = new BindingTable(RING_BINDINGS);

  constructor(items: readonly Collapsible[], options: FocusRingOptions) {
    this.items = items;
    this.fg = options.fg;
    this.legendOverride = options.legend;
    this.showLegend = options.showLegend ?? true;
    this.cursor = new FocusCursor(items.length, { wrap: true });
  }

  /** Index of the focused item, or -1 when the ring is empty. */
  get focusedIndex(): number {
    return this.items.length === 0 ? -1 : this.cursor.index;
  }

  /** The focused item, or undefined when the ring is empty. */
  get focused(): Collapsible | undefined {
    return this.items[this.cursor.index];
  }

  /** Move focus to the next item, wrapping. */
  focusNext(): void {
    this.cursor.move(1, "key");
  }

  /** Move focus to the previous item, wrapping. */
  focusPrev(): void {
    this.cursor.move(-1, "key");
  }

  toggleFocused(): void {
    this.focused?.toggle();
  }

  setAllExpanded(value: boolean): void {
    for (const item of this.items) item.setExpanded(value);
  }

  /**
   * Route one key. Returns whether it was consumed so a host can fall through
   * to its own bindings on anything the ring ignores.
   */
  handleInput(data: string): boolean {
    return this.apply(this.table.key(data));
  }

  /**
   * Route one mouse report against a hit-test result. Returns whether it was
   * consumed, so a host can let an unclaimed report fall through.
   */
  handlePointer(event: SgrMouseEvent, hit: PointerHit): boolean {
    const intent = this.table.pointer(event, hit);
    return intent === undefined ? false : this.apply(intent);
  }

  /** The legend this ring advertises at `width`, generated from its table. */
  legend(width: number): string {
    return this.legendOverride ?? legendText(RING_BINDINGS, width);
  }

  /** Cheap fingerprint of focus + per-item expansion for the render memo. */
  stateHash(): string {
    const bits = this.items.map((item) => (item.expanded ? "1" : "0")).join("");
    return `${this.focusedIndex}:${bits}`;
  }

  render(width: number): string[] {
    const focus = this.cursor.index;
    const out = this.items.flatMap((item, i) => item.render(width, i === focus));
    if (this.showLegend && this.items.length > 0) {
      out.push(fit(renderSpans(span("dim", this.legend(width)), this.fg), width));
    }
    return out;
  }

  /**
   * Apply one decoded intent, whichever device produced it. `pin` toggles the
   * section a pointer named and every section when nothing was named — the
   * keyboard's expand-all and a click on one header are the same capability at
   * two granularities.
   */
  private apply(intent: Intent): boolean {
    switch (intent.kind) {
      case "move":
      case "page":
      case "point":
        this.cursor.apply(intent);
        return true;
      case "activate":
        this.cursor.apply(intent);
        this.toggleFocused();
        return true;
      case "pin": {
        const named = intent.index === undefined ? undefined : this.items[intent.index];
        if (named !== undefined) named.toggle();
        // Expand all if any is collapsed, else collapse all.
        else this.setAllExpanded(this.items.some((item) => !item.expanded));
        return true;
      }
      default:
        return false;
    }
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
