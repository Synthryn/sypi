/**
 * jardopi-core/tui/tabs — the multi-pane tabbed dialog (components tier, T-339).
 *
 * Generalised from jardopi-ask's T-312 prompt: a strip of validity-marked chips
 * across the top, one pane body shown at a time, an optional trailing review
 * pane summarising every tab, and uniform cross-tab navigation. The component
 * owns only the *chrome* — the chip strip, the active-tab cursor, the review
 * tab, and a key legend — and delegates each pane's body to a `LineBuilder`, so
 * a caller (ask, and any future multi-question dialog) keeps its own per-pane
 * input while sharing one tabbed shell. `Tabs.handleInput` consumes only the
 * tab-switch and escape keys and reports everything else back as `"ignored"`, so
 * the host routes body keys itself; every advertised key is in the legend, and
 * the chip strip truncates rather than wraps at narrow widths.
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Fg } from "../card.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";
import type { LineBuilder } from "./layout.ts";
import { renderSpans, span } from "./span.ts";

// Raw key sequences a mounted component receives through `handleInput`.
const KEY_LEFT = "[D";
const KEY_RIGHT = "[C";
const KEY_TAB = "\t";
const KEY_BACKTAB = "[Z"; // shift+tab
const KEY_ESC = "";

// Nerd Font validity marks (the terminal is NF-patched; the glyph gate bans
// the plain check/geometric-shape codepoints these replace).
const MARK_VALID = "\u{f00c}"; // fa check — this tab is complete
const MARK_PENDING = "\u{f10c}"; // fa circle-o — this tab still needs input

/** Canonical tabs legend — advertises every key `Tabs` itself honours. */
const DEFAULT_LEGEND = "←→/tab switch · esc cancel";

/** Theme role for the marker/label of a valid, inactive tab. */
const VALID_ROLE: ThemeColor = "success";
/** Theme role for the active tab's chip. */
const ACTIVE_ROLE: ThemeColor = "accent";

/** One tab: a chip label, a validity flag, and the pane body builder. */
export interface TabPane {
  /** Chip label shown in the tab strip (keep it short — it truncates when narrow). */
  readonly label: string;
  /** Validity marker: a tick when complete, a neutral ring while it still needs input. */
  readonly valid: boolean;
  /** Pane body at the render width, shown only while this tab is active. */
  readonly body: LineBuilder;
}

export interface TabsOptions {
  /** Theme colouring function (`theme.fg`, or a test double). */
  readonly fg: Fg;
  /** Embolden the active chip (`theme.bold`); identity when omitted. */
  readonly bold?: (text: string) => string;
  /** A trailing review pane summarising every tab (multi-pane dialogs only). */
  readonly review?: LineBuilder;
  /** Chip label for the review tab (default `"review"`). */
  readonly reviewLabel?: string;
  /** Key legend row beneath the body (default the canonical tabs legend). */
  readonly legend?: string;
  /** Show the legend row (default true). */
  readonly showLegend?: boolean;
}

/** One review row: a tab's label, the value chosen for it, and its validity. */
export interface ReviewRow {
  /** Row label, e.g. the tab header. */
  readonly label: string;
  /** Chosen value; an empty string renders as `"not set"`. */
  readonly value: string;
  /** Validity marker for the row. */
  readonly valid: boolean;
}

/** What a key did to the tab strip; `"ignored"` keys are the host's to handle. */
export type TabsSignal = "cancel" | "moved" | "ignored";

/** Fit one already-painted line to at most `width` columns (ANSI/wide-aware). */
function fit(line: string, width: number): string {
  if (width <= 0) return "";
  return visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…");
}

/**
 * A review-pane body builder: one validity-marked `<mark> <label>: <value>` row
 * per entry, painted through the tab colours, with a plain empty state. Wrap it
 * in `card()` for the framed look, or pass it straight as `TabsOptions.review`.
 */
export function reviewPane(rows: readonly ReviewRow[], fg: Fg): LineBuilder {
  return (width) => {
    if (rows.length === 0) return [fit(fg("dim", "nothing to review yet"), width)];
    return rows.map((row) => {
      const mark = row.valid ? MARK_VALID : MARK_PENDING;
      const value = row.value === "" ? "not set" : row.value;
      const role: ThemeColor = row.valid ? VALID_ROLE : "dim";
      return fit(renderSpans(span(role, `${mark} ${row.label}: ${value}`), fg), width);
    });
  };
}

/**
 * A tabbed dialog over a set of panes plus an optional review pane. Owns the
 * active-tab cursor and the chip strip; cycles tabs on ←/→ and tab/shift-tab,
 * cancels on escape, and reports every other key as `"ignored"` for the host.
 * `render` draws the chip strip, the active body, and the legend; `stateHash`
 * fingerprints the active index and per-tab validity for the render memo.
 */
export class Tabs {
  private readonly panes: readonly TabPane[];
  private readonly fg: Fg;
  private readonly bold: (text: string) => string;
  private readonly review: LineBuilder | undefined;
  private readonly reviewLabel: string;
  private readonly legend: string;
  private readonly showLegend: boolean;
  private active: number;

  constructor(panes: readonly TabPane[], options: TabsOptions) {
    this.panes = panes;
    this.fg = options.fg;
    this.bold = options.bold ?? ((text) => text);
    this.review = options.review;
    this.reviewLabel = options.reviewLabel ?? "review";
    this.legend = options.legend ?? DEFAULT_LEGEND;
    this.showLegend = options.showLegend ?? true;
    this.active = 0;
  }

  /** Total tabs including the review tab (when present). */
  private get tabCount(): number {
    return this.panes.length + (this.review !== undefined ? 1 : 0);
  }

  /** Index of the review tab, or -1 when there is none. */
  get reviewIndex(): number {
    return this.review !== undefined ? this.panes.length : -1;
  }

  /** The active tab index (0-based; equals `reviewIndex` on the review tab). */
  get activeIndex(): number {
    return this.active;
  }

  /** Whether the review tab is the active one. */
  get onReview(): boolean {
    return this.active === this.reviewIndex;
  }

  /** Move the cursor directly (clamped to the tab range). */
  setActive(index: number): void {
    const count = this.tabCount;
    if (count === 0) return;
    this.active = Math.min(Math.max(0, Math.floor(index)), count - 1);
  }

  /** Move to the next tab, wrapping. */
  next(): void {
    const count = this.tabCount;
    if (count > 0) this.active = (this.active + 1) % count;
  }

  /** Move to the previous tab, wrapping. */
  prev(): void {
    const count = this.tabCount;
    if (count > 0) this.active = (this.active + count - 1) % count;
  }

  /**
   * Route one key: ←/→ and tab/shift-tab switch tabs, escape cancels, and
   * anything else is `"ignored"` for the host to handle against the active pane.
   */
  handleInput(data: string): TabsSignal {
    switch (data) {
      case KEY_RIGHT:
      case KEY_TAB:
        this.next();
        return "moved";
      case KEY_LEFT:
      case KEY_BACKTAB:
        this.prev();
        return "moved";
      case KEY_ESC:
        return "cancel";
      default:
        return "ignored";
    }
  }

  /** Cheap fingerprint of the active tab plus per-tab validity for the memo. */
  stateHash(): string {
    return `${this.active}:${this.panes.map((p) => (p.valid ? "1" : "0")).join("")}`;
  }

  /** One chip: `<mark> <label>`, active in accent+bold, valid in success, else dim. */
  private chip(label: string, valid: boolean, activeChip: boolean): string {
    const mark = valid ? MARK_VALID : MARK_PENDING;
    const text = `${mark} ${label}`;
    if (activeChip) return renderSpans(span(ACTIVE_ROLE, this.bold(text)), this.fg);
    return renderSpans(span(valid ? VALID_ROLE : "dim", text), this.fg);
  }

  /** The chip strip: one chip per pane plus the review chip, joined and fitted. */
  private strip(width: number): string {
    const chips = this.panes.map((p, i) => this.chip(p.label, p.valid, i === this.active));
    if (this.review !== undefined) {
      const allValid = this.panes.every((p) => p.valid);
      chips.push(this.chip(this.reviewLabel, allValid, this.active === this.reviewIndex));
    }
    return fit(chips.join(this.fg("dim", " · ")), width);
  }

  /**
   * The full dialog: chip strip, a blank rule, the active pane's body (or the
   * review pane), a blank rule, and the legend. Every line is fitted to `width`;
   * the chip strip truncates rather than wrapping when the tabs do not fit.
   */
  render(width: number): string[] {
    const lines = [this.strip(width), ""];
    const body =
      this.onReview && this.review !== undefined
        ? this.review(width)
        : (this.panes[this.active]?.body(width) ?? []);
    for (const line of body) lines.push(fit(line, width));
    if (this.showLegend) {
      lines.push("", fit(renderSpans(span("dim", this.legend), this.fg), width));
    }
    return lines;
  }
}
