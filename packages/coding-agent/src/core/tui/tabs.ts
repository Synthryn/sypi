import type { LineBuilder } from "./component.ts";
import type { BoundTheme } from "./span.ts";
import { fitLine } from "./layout.ts";
import { visibleWidth, type RenderContext } from "@synthryn/sypi-tui";

const KEY_LEFT = "\u001b[D";
const KEY_RIGHT = "\u001b[C";
const KEY_BACKTAB = "\u001b[Z";
const KEY_ESCAPE = "\u001b";
const VALID_MARK = "\u{f00c}";
const PENDING_MARK = "\u{f10c}";

export interface TabPane {
  readonly label: string;
  readonly valid: boolean;
  readonly body: LineBuilder;
}

export interface ReviewRow {
  readonly label: string;
  readonly value: string;
  readonly valid: boolean;
}

export interface TabsOptions {
  readonly theme: Pick<BoundTheme, "fg" | "bold">;
  readonly review?: LineBuilder;
  readonly reviewLabel?: string;
  readonly legend?: string;
  readonly showLegend?: boolean;
  /** Prefix used for the optional pointer regions published by the strip. */
  readonly pointerPrefix?: string;
  /** Keep caller-owned navigation state synchronized with pointer changes. */
  readonly onActiveChange?: (index: number) => void;
  /** Give pointer dismissal the same safe exit as Escape. */
  readonly onCancel?: () => void;
}

export type TabsSignal = "cancel" | "moved" | "ignored";

export function reviewPane(rows: readonly ReviewRow[], theme: Pick<BoundTheme, "fg">): LineBuilder {
  return (width) => {
    if (rows.length === 0) return [fitLine(theme.fg("dim", "no review rows"), width)];
    return rows.map((row) => {
      const mark = row.valid ? VALID_MARK : PENDING_MARK;
      const value = row.value === "" ? "not set" : row.value;
      return fitLine(
        theme.fg(row.valid ? "success" : "dim", `${mark} ${row.label}: ${value}`),
        width,
      );
    });
  };
}

export class Tabs {
  private active = 0;
  private readonly panes: readonly TabPane[];
  private readonly options: TabsOptions;
  private readonly reviewLabel: string;
  private readonly legend: string;
  private readonly showLegend: boolean;
  private readonly pointerPrefix: string;

  constructor(panes: readonly TabPane[], options: TabsOptions) {
    this.panes = panes;
    this.options = options;
    this.reviewLabel = options.reviewLabel ?? "review";
    this.legend = options.legend ?? "←→/tab/wheel switch · esc close";
    this.showLegend = options.showLegend ?? true;
    this.pointerPrefix = options.pointerPrefix ?? "tabs";
  }

  private get count(): number {
    return this.panes.length + (this.options.review === undefined ? 0 : 1);
  }

  get activeIndex(): number {
    return this.active;
  }

  get reviewIndex(): number {
    return this.options.review === undefined ? -1 : this.panes.length;
  }

  get onReview(): boolean {
    return this.active === this.reviewIndex;
  }

  setActive(index: number): void {
    if (this.count === 0) return;
    const next = Math.min(Math.max(0, Math.floor(index)), this.count - 1);
    if (next === this.active) return;
    this.active = next;
    this.options.onActiveChange?.(next);
  }

  next(): void {
    if (this.count > 0) this.setActive((this.active + 1) % this.count);
  }

  prev(): void {
    if (this.count > 0) this.setActive((this.active + this.count - 1) % this.count);
  }

  handleInput(data: string): TabsSignal {
    switch (data) {
      case KEY_RIGHT:
      case "\t":
        this.next();
        return "moved";
      case KEY_LEFT:
      case KEY_BACKTAB:
        this.prev();
        return "moved";
      case KEY_ESCAPE:
        return "cancel";
      default:
        return "ignored";
    }
  }

  stateHash(): string {
    return `${this.active}:${this.panes.map((pane) => (pane.valid ? "1" : "0")).join("")}`;
  }

  private chip(label: string, valid: boolean, active: boolean): string {
    const text = `${valid ? VALID_MARK : PENDING_MARK} ${label}`;
    if (active) return this.options.theme.fg("accent", this.options.theme.bold(text));
    return this.options.theme.fg(valid ? "success" : "dim", text);
  }

  private strip(width: number, context?: RenderContext): string {
    const chips = this.panes.map((pane, index) =>
      this.chip(pane.label, pane.valid, index === this.active),
    );
    if (this.options.review !== undefined) {
      chips.push(
        this.chip(
          this.reviewLabel,
          this.panes.every((pane) => pane.valid),
          this.onReview,
        ),
      );
    }
    const separator = this.options.theme.fg("dim", " · ");
    let column = 0;
    chips.forEach((chip, index) => {
      const chipWidth = visibleWidth(chip);
      if (column + chipWidth <= width) {
        context?.publish({
          id: `${this.pointerPrefix}-tab-${index}`,
          column,
          row: 0,
          width: Math.max(1, chipWidth),
          height: 1,
          activateOnRelease: true,
          handlePointer: (intent) => {
            if (intent.copyMode === true) return;
            if (intent.kind === "hover" || intent.kind === "activate") this.setActive(index);
            else if (intent.kind === "scroll") this.setActive(this.active + intent.delta);
            else if (intent.kind === "dismiss") this.options.onCancel?.();
          },
        });
      }
      column += chipWidth;
      if (index < chips.length - 1) column += visibleWidth(separator);
    });
    return fitLine(chips.join(separator), width);
  }

  render(width: number, context?: RenderContext): string[] {
    const lines = [this.strip(width, context), ""];
    const body =
      this.onReview && this.options.review !== undefined
        ? this.options.review(width, context?.offset(lines.length))
        : (this.panes[this.active]?.body(width, context?.offset(lines.length)) ?? []);
    lines.push(...body.map((line) => fitLine(line, width)));
    if (this.showLegend) lines.push("", fitLine(this.options.theme.fg("dim", this.legend), width));
    return lines;
  }
}
