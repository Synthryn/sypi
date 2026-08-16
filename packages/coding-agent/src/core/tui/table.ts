import type {
  CancelClaim,
  Component,
  PointerIntent,
  RenderContext,
  TuiInputEvent,
  TuiInputLayer,
} from "@synthryn/sypi-tui";
import { fitLine } from "./layout.ts";
import { clampLines, visibleWidth } from "./width.ts";

export type TableColumnSize = number | "grow";
export type TableColumnAlign = "left" | "center" | "right";

export interface TableColumn<Row> {
  readonly id: string;
  readonly header: string;
  readonly render: (row: Row) => string;
  readonly size?: TableColumnSize;
  readonly align?: TableColumnAlign;
}

export interface TableSelection<Row> {
  readonly row: Row;
  readonly index: number;
}

export interface TableTheme {
  readonly header?: (text: string) => string;
  readonly selected?: (text: string) => string;
  readonly muted?: (text: string) => string;
  readonly legend?: (text: string) => string;
}

export interface TableOptions<Row> {
  readonly columns: readonly TableColumn<Row>[];
  readonly rows?: readonly Row[];
  readonly initialIndex?: number;
  readonly showHeader?: boolean;
  readonly gap?: number;
  readonly emptyState?: string;
  readonly legend?: string | false;
  readonly theme?: TableTheme;
  readonly onSelect?: (selection: TableSelection<Row>) => void;
  readonly onSelectionChange?: (selection: TableSelection<Row>) => void;
  readonly onCancel?: () => void;
}

function widthOf(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function rowsOf(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function gapOf(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value) ? 1 : Math.max(0, Math.floor(value));
}

function fitCell(text: string, width: number, align: TableColumnAlign): string {
  if (width <= 0) return "";
  const fitted = fitLine(text, width);
  const slack = Math.max(0, width - visibleWidth(fitted));
  if (align === "right") return `${" ".repeat(slack)}${fitted}`;
  if (align === "center") {
    const lead = Math.floor(slack / 2);
    return `${" ".repeat(lead)}${fitted}${" ".repeat(slack - lead)}`;
  }
  return `${fitted}${" ".repeat(slack)}`;
}

function defaultLegend(width: number): string {
  if (width < 20) return "↑↓ ↵/click esc";
  if (width < 40) return "↑↓/wheel · enter/click select · esc close";
  return "↑↓/wheel move · enter/click select · esc close";
}

interface ColumnLayout {
  readonly widths: readonly number[];
  readonly gap: number;
}

function columnLayout<Row>(
  columns: readonly TableColumn<Row>[],
  width: number,
  gap: number,
): ColumnLayout {
  const available = Math.max(0, width - gap * Math.max(0, columns.length - 1));
  const widths = columns.map(() => 0);
  let remaining = available;
  const grow: number[] = [];
  columns.forEach((column, index) => {
    if (column.size === "grow" || column.size === undefined) {
      grow.push(index);
      return;
    }
    const fixed = Math.min(Math.max(0, Math.floor(column.size)), remaining);
    widths[index] = fixed;
    remaining -= fixed;
  });
  if (grow.length > 0) {
    const base = Math.floor(remaining / grow.length);
    const extra = remaining % grow.length;
    grow.forEach((index, position) => {
      widths[index] = base + (position < extra ? 1 : 0);
    });
  }
  return { widths, gap };
}

/** A selectable, width-safe data table with shared keyboard and pointer semantics. */
export class Table<Row> implements Component {
  private readonly columns: readonly TableColumn<Row>[];
  private rows: readonly Row[];
  private readonly showHeader: boolean;
  private readonly gap: number;
  private readonly emptyState: string;
  private readonly legend: string | false | undefined;
  private readonly theme: TableTheme;
  private readonly onSelect: ((selection: TableSelection<Row>) => void) | undefined;
  private readonly onSelectionChange: ((selection: TableSelection<Row>) => void) | undefined;
  private readonly onCancel: (() => void) | undefined;
  private readonly claim: CancelClaim;
  private readonly layer: TuiInputLayer;
  private index: number;
  private disposed = false;

  constructor(options: TableOptions<Row>) {
    this.columns = [...options.columns];
    this.rows = [...(options.rows ?? [])];
    this.showHeader = options.showHeader ?? true;
    this.gap = gapOf(options.gap);
    this.emptyState = options.emptyState ?? "no rows available";
    this.legend = options.legend;
    this.theme = options.theme ?? {};
    this.onSelect = options.onSelect;
    this.onSelectionChange = options.onSelectionChange;
    this.onCancel = options.onCancel;
    this.index = this.normalizeIndex(options.initialIndex ?? 0);
    this.claim = {
      rung: "focused-layer",
      isActive: (): boolean => !this.disposed && this.onCancel !== undefined,
      settle: (): void => this.onCancel?.(),
    };
    this.layer = {
      pointerPolicy: "full",
      handleInput: (event): void => this.handleEvent(event),
    };
  }

  get activeIndex(): number {
    return this.index;
  }

  get cancelClaim(): CancelClaim {
    return this.claim;
  }

  get inputLayer(): TuiInputLayer {
    return this.layer;
  }

  get pointerPolicy(): "full" {
    return "full";
  }

  getSelection(): TableSelection<Row> | undefined {
    const row = this.rows[this.index];
    return row === undefined ? undefined : { row, index: this.index };
  }

  setRows(rows: readonly Row[]): void {
    this.rows = [...rows];
    this.index = this.normalizeIndex(this.index);
  }

  setSelectedIndex(index: number): void {
    this.setIndex(index, true);
  }

  handleInput(data: string): void {
    if (data === "\x1b[A") this.move(-1);
    else if (data === "\x1b[B") this.move(1);
    else if (data === "\x1b[5~") this.move(-5);
    else if (data === "\x1b[6~") this.move(5);
    else if (data === "\x1b[H") this.setIndex(0, true);
    else if (data === "\x1b[F") this.setIndex(this.rows.length - 1, true);
    else if (data === "\r" || data === "\n") this.select();
    else if (data === "\x1b" || data === "q") this.onCancel?.();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderRows(widthOf(width), undefined, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderRows(widthOf(width), rowsOf(rows), context);
  }

  invalidate(): void {}

  dispose(): void {
    this.disposed = true;
  }

  private renderRows(width: number, rows: number | undefined, context?: RenderContext): string[] {
    const layout = columnLayout(this.columns, width, this.gap);
    const lines: string[] = [];
    if (this.showHeader) {
      lines.push(
        this.renderCells(
          this.columns.map((column) => column.header),
          layout,
          false,
          true,
        ),
      );
    }

    const bodyRows =
      rows === undefined ? this.rows.length : Math.max(0, rows - Number(this.showHeader));
    if (this.rows.length === 0) {
      const empty = this.theme.muted?.(this.emptyState) ?? this.emptyState;
      lines.push(fitLine(empty, width));
    } else {
      const range = this.visibleRange(bodyRows);
      for (let index = range.start; index < range.end; index += 1) {
        const row = this.rows[index];
        if (row === undefined) continue;
        const rowLine = this.renderCells(
          this.columns.map((column) => column.render(row)),
          layout,
          index === this.index,
          false,
        );
        lines.push(rowLine);
        context?.publish({
          id: `table-row-${index}`,
          column: 0,
          row: lines.length - 1,
          width,
          height: 1,
          activateOnRelease: true,
          handlePointer: (intent: PointerIntent): void => {
            if (intent.kind === "hover") this.setIndex(index, true);
            else if (intent.kind === "activate") {
              this.setIndex(index, true);
              this.select();
            } else if (intent.kind === "scroll") this.move(intent.delta);
          },
        });
        if (this.gap > 0 && index < range.end - 1) {
          for (let gap = 0; gap < this.gap; gap += 1) lines.push("");
        }
      }
    }

    if (this.legend !== false && rows !== undefined && rows >= 2) {
      const legend =
        this.theme.legend?.(this.legend ?? defaultLegend(width)) ??
        this.legend ??
        defaultLegend(width);
      lines.push(fitLine(legend, width));
    }
    return clampLines(rows === undefined ? lines : lines.slice(0, rows), width);
  }

  private renderCells(
    values: readonly string[],
    layout: ColumnLayout,
    selected: boolean,
    header: boolean,
  ): string {
    const cells = values.map((value, index) =>
      fitCell(value, layout.widths[index] ?? 0, this.columns[index]?.align ?? "left"),
    );
    const raw = cells.join(" ".repeat(layout.gap));
    const styled = header
      ? (this.theme.header?.(raw) ?? raw)
      : selected
        ? (this.theme.selected?.(raw) ?? raw)
        : raw;
    return fitLine(
      styled,
      layout.widths.reduce((sum, value) => sum + value, 0) +
        layout.gap * Math.max(0, values.length - 1),
    );
  }

  private visibleRange(bodyRows: number): { readonly start: number; readonly end: number } {
    const budget = Math.max(1, bodyRows);
    const start = Math.max(0, Math.min(this.index - budget + 1, this.rows.length - budget));
    return { start, end: Math.min(this.rows.length, start + budget) };
  }

  private handleEvent(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.handleInput(event.data);
      return;
    }
    if (event.action === "wheel") this.move(event.delta);
  }

  private move(delta: number): void {
    this.setIndex(this.index + Math.trunc(delta), true);
  }

  private select(): void {
    const selection = this.getSelection();
    if (selection !== undefined) this.onSelect?.(selection);
  }

  private setIndex(index: number, notify: boolean): void {
    const next = this.normalizeIndex(index);
    if (next === this.index) return;
    this.index = next;
    if (notify) {
      const selection = this.getSelection();
      if (selection !== undefined) this.onSelectionChange?.(selection);
    }
  }

  private normalizeIndex(index: number): number {
    if (this.rows.length === 0) return 0;
    return Math.max(
      0,
      Math.min(Number.isFinite(index) ? Math.floor(index) : 0, this.rows.length - 1),
    );
  }
}
