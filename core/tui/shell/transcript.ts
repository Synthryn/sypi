/**
 * sypi-core/tui/shell/transcript — the inline conversation log, and the
 * openable version of it that the pointer can reach.
 *
 * Two rules had to hold at once: click-to-open works throughout the transcript,
 * and mouse input never routes over the inline transcript. They meet here.
 * The inline transcript is the base layer with pointer policy `none`, so mouse
 * tracking is never armed over it and the terminal keeps its own selection and
 * copy. The same entries, over the same cursor, are also reachable as a
 * full-height overlay whose policy is `full` — that is where wheel, hover and
 * click-to-open live. Nothing is keyboard-only and nothing is mouse-only: the
 * inline surface steps and expands by key, the overlay does both by either.
 *
 * Sharing one {@link FocusCursor} between the two is what makes that seamless:
 * opening the overlay lands on the entry the keyboard was already on, and
 * closing it leaves focus where the pointer put it.
 */
import type { ThemeColor } from "@synthryn/sypi-coding-agent";
import type { Fg } from "../../card.ts";
import { type Density, entryRows } from "../density.ts";
import {
  COMMIT_BINDING,
  CURSOR_BINDING,
  DISMISS_BINDING,
  PAGE_BINDING,
  PIN_BINDING,
} from "../event.ts";
import { FocusCursor, TRANSCRIPT_LAYER } from "../focus.ts";
import { span, type StyledText } from "../span.ts";
import { ListSurface, type SurfaceItem } from "./surface.ts";

/** Who produced an entry. Chooses a semantic role, never a colour. */
export type TranscriptRole = "user" | "assistant" | "tool" | "notice";

const ROLE_COLOR: Readonly<Record<TranscriptRole, ThemeColor>> = {
  user: "accent",
  assistant: "mdQuote",
  tool: "toolOutput",
  notice: "dim",
};

/** Entries older than this are dropped from memory, not folded on screen. */
export const DEFAULT_SCROLLBACK_ENTRIES = 500;

export interface TranscriptEntry {
  readonly id: string;
  readonly role: TranscriptRole;
  /** The always-visible header line. */
  readonly title: StyledText;
  /** Lines shown while the entry is collapsed. */
  readonly summary?: readonly StyledText[];
  /** Full payload, built at the inner width, shown while expanded. */
  readonly detail?: (width: number) => readonly StyledText[];
  /** Footer hint on a framed entry's bottom rule. */
  readonly hint?: string;
}

/**
 * The inline transcript's bindings. It carries no `commit`: an inline entry
 * has nothing to open onto, and expansion already follows focus. Pinning is
 * how an entry stays open past the cursor, and its pointer form only ever
 * fires on the overlay, where a pointer is actually delivered.
 */
export const TRANSCRIPT_BINDINGS = [CURSOR_BINDING, PAGE_BINDING, PIN_BINDING] as const;

/**
 * The overlay adds what the inline log has nowhere to put: a way out, and a
 * commit — enter, or a click on an entry's body, opens that turn. A click on
 * an entry's header rule pins it instead, exactly as the legend advertises.
 */
export const TRANSCRIPT_OVERLAY_BINDINGS = [
  CURSOR_BINDING,
  PAGE_BINDING,
  COMMIT_BINDING,
  PIN_BINDING,
  DISMISS_BINDING,
] as const;

export interface TranscriptOptions {
  readonly fg: Fg;
  readonly density?: Density;
  /** Visible rows the inline surface windows to. */
  readonly budget?: number;
  /** Entries retained before the oldest are dropped. */
  readonly maxEntries?: number;
  /** Deterministic cursor clock for tests. */
  readonly now?: () => number;
}

export interface TranscriptOverlayOptions {
  /** Visible rows the overlay windows to — a full-height overlay passes its height. */
  readonly budget?: number;
  readonly onClose?: () => void;
  /** Called when an entry is opened outright (enter, or a click on its body). */
  readonly onOpen?: (entry: TranscriptEntry) => void;
}

function itemFor(entry: TranscriptEntry): SurfaceItem {
  return {
    header: span(ROLE_COLOR[entry.role], entry.title),
    ...(entry.summary !== undefined ? { summary: entry.summary } : {}),
    ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
    ...(entry.hint !== undefined ? { hint: entry.hint } : {}),
  };
}

/**
 * The conversation log. Holds the entries and the one cursor over them; hands
 * out the inline surface and, on demand, the pointer-reachable overlay.
 */
export class Transcript {
  readonly cursor: FocusCursor;

  private entries: TranscriptEntry[] = [];
  private readonly options: TranscriptOptions;
  private readonly maxEntries: number;
  private readonly surfaces: ListSurface[] = [];

  constructor(options: TranscriptOptions) {
    this.options = options;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_SCROLLBACK_ENTRIES);
    this.cursor = new FocusCursor(0, {
      ...(options.budget !== undefined ? { page: options.budget } : {}),
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
  }

  get count(): number {
    return this.entries.length;
  }

  all(): readonly TranscriptEntry[] {
    return this.entries;
  }

  /** The entry the cursor is on, or undefined while the transcript is empty. */
  focused(): TranscriptEntry | undefined {
    return this.entries[this.cursor.index];
  }

  /**
   * Append an entry and follow it, the way a transcript that is being written
   * to should behave. Drops the oldest entries past the retention bound —
   * a memory bound, not a visual fold: older entries keep their full chrome.
   */
  append(entry: TranscriptEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries = this.entries.slice(this.entries.length - this.maxEntries);
    }
    this.sync();
    this.cursor.last("key");
  }

  clear(): void {
    this.entries = [];
    this.sync();
  }

  /**
   * Rows the whole transcript costs at `density`, given a typical body height.
   * Carded spends three more rows per entry than dense, so a caller sizing a
   * scrollback window does arithmetic rather than discovering it at runtime.
   */
  rowCost(density: Density, bodyRows = 1): number {
    return entryRows(density, bodyRows, this.entries.length);
  }

  /**
   * The inline surface: the base layer, pointer policy `none`. Mouse tracking
   * is never armed over it, so terminal selection and copy keep working.
   */
  inline(): ListSurface {
    const surface = new ListSurface({
      id: TRANSCRIPT_LAYER.id,
      pointer: TRANSCRIPT_LAYER.pointer,
      fg: this.options.fg,
      emptyState: span("dim", "no messages yet - type to start"),
      bindings: [...TRANSCRIPT_BINDINGS],
      cursor: this.cursor,
      ...(this.options.density !== undefined ? { density: this.options.density } : {}),
      ...(this.options.budget !== undefined ? { budget: this.options.budget } : {}),
    });
    return this.track(surface);
  }

  /**
   * The same entries as a full-height overlay with pointer policy `full`:
   * wheel scrolls, hover moves focus, a click on an entry's header pins it
   * open and a click on its body opens it.
   */
  overlay(options: TranscriptOverlayOptions = {}): ListSurface {
    const surface = new ListSurface({
      id: "transcript-overlay",
      pointer: "full",
      fg: this.options.fg,
      emptyState: span("dim", "no messages yet - q/esc close"),
      bindings: [...TRANSCRIPT_OVERLAY_BINDINGS],
      cursor: this.cursor,
      ...(this.options.density !== undefined ? { density: this.options.density } : {}),
      ...(options.budget !== undefined ? { budget: options.budget } : {}),
      onActivate: (index): void => {
        const entry = this.entries[index];
        if (entry !== undefined) options.onOpen?.(entry);
      },
      ...(options.onClose !== undefined ? { onCancel: options.onClose } : {}),
    });
    return this.track(surface);
  }

  private track(surface: ListSurface): ListSurface {
    this.surfaces.push(surface);
    surface.setItems(this.entries.map(itemFor));
    return surface;
  }

  /**
   * Push the current entries into every surface handed out so far. The cursor
   * is resized here rather than by a surface, so the transcript counts entries
   * correctly before any surface has been asked for.
   */
  private sync(): void {
    this.cursor.setCount(this.entries.length);
    const items = this.entries.map(itemFor);
    for (const surface of this.surfaces) surface.setItems(items);
  }
}
