import type { LineBuilder } from "./component.ts";
import type { BoundTheme } from "./span.ts";
import { truncateToWidth, visibleWidth } from "./width.ts";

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
}

export type TabsSignal = "cancel" | "moved" | "ignored";

function fit(line: string, width: number): string {
  if (width <= 0) return "";
  return visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…");
}

export function reviewPane(rows: readonly ReviewRow[], theme: Pick<BoundTheme, "fg">): LineBuilder {
  return (width) => {
    if (rows.length === 0) return [fit(theme.fg("dim", "nothing to review yet"), width)];
    return rows.map((row) => {
      const mark = row.valid ? VALID_MARK : PENDING_MARK;
      const value = row.value === "" ? "not set" : row.value;
      return fit(theme.fg(row.valid ? "success" : "dim", `${mark} ${row.label}: ${value}`), width);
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

  constructor(panes: readonly TabPane[], options: TabsOptions) {
    this.panes = panes;
    this.options = options;
    this.reviewLabel = options.reviewLabel ?? "review";
    this.legend = options.legend ?? "←→/tab switch · q/esc cancel";
    this.showLegend = options.showLegend ?? true;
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
    this.active = Math.min(Math.max(0, Math.floor(index)), this.count - 1);
  }

  next(): void {
    if (this.count > 0) this.active = (this.active + 1) % this.count;
  }

  prev(): void {
    if (this.count > 0) this.active = (this.active + this.count - 1) % this.count;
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

  private strip(width: number): string {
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
    return fit(chips.join(this.options.theme.fg("dim", " · ")), width);
  }

  render(width: number): string[] {
    const lines = [this.strip(width), ""];
    const body =
      this.onReview && this.options.review !== undefined
        ? this.options.review(width)
        : (this.panes[this.active]?.body(width) ?? []);
    lines.push(...body.map((line) => fit(line, width)));
    if (this.showLegend) lines.push("", fit(this.options.theme.fg("dim", this.legend), width));
    return lines;
  }
}
