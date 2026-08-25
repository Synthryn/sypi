import {
  type CancelClaim,
  type Component,
  matchesKey,
  type PointerIntent,
  type PointerPolicy,
  type RenderContext,
  scrollbarGeometry,
  type ScrollbarMode,
  ScrollView,
  type ScrollViewTheme,
  thumbStartForTopOffset,
  topOffsetForThumbStart,
  type TuiInputEvent,
  type TuiInputLayer,
  type VirtualizedLines,
  virtualizedLinesFromArray,
} from "@synthryn/sypi-tui";
import type { ComponentOwnership } from "./interaction.ts";
import { fitLine } from "./layout.ts";

export interface ScrollFrameState {
  readonly columns: number;
  readonly viewportRows: number;
  readonly contentRows: number;
  readonly offset: number;
  readonly maxOffset: number;
  readonly canScrollUp: boolean;
  readonly canScrollDown: boolean;
}

export type ScrollFrameMessage = string | ((state: ScrollFrameState) => string);

interface ScrollFrameBaseOptions {
  readonly columns: number;
  readonly rows: number;
  readonly id?: string;
  readonly scrollbar?: ScrollbarMode | boolean;
  readonly scrollbarTheme?: ScrollViewTheme;
  readonly trackChar?: string;
  readonly thumbChar?: string;
  readonly ellipsis?: string;
  readonly emptyState?: ScrollFrameMessage;
  readonly overflowHint?: ScrollFrameMessage;
}

export type ScrollFrameOptions = ScrollFrameBaseOptions &
  (
    | {
        readonly child: Component;
        readonly childOwnership: ComponentOwnership;
        readonly lines?: never;
      }
    | {
        readonly child?: never;
        readonly childOwnership?: never;
        readonly lines: readonly string[] | VirtualizedLines;
      }
  );

interface ContentMeasurement {
  readonly rows: number;
  readonly materialized?: readonly string[];
}

interface ScrollFrameLayout {
  readonly columns: number;
  readonly contentColumns: number;
  readonly contentRows: number;
  readonly viewportRows: number;
  readonly maxOffset: number;
  readonly showHint: boolean;
  readonly showScrollbar: boolean;
  readonly materialized?: readonly string[];
}

function extent(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

function scrollbarMode(value: ScrollFrameBaseOptions["scrollbar"]): ScrollbarMode {
  if (value === true) return "auto";
  if (value === false) return "never";
  return value ?? "auto";
}

function isVirtualizedLines(
  lines: readonly string[] | VirtualizedLines,
): lines is VirtualizedLines {
  return !Array.isArray(lines);
}

function shiftPointerIntent(intent: PointerIntent, rowDelta: number): PointerIntent {
  return { ...intent, row: intent.row + rowDelta };
}

function windowedContext(
  context: RenderContext,
  start: number,
  end: number,
  relativeRow = 0,
  onDragEdge?: (direction: -1 | 1) => void,
): RenderContext {
  return {
    publish: (region): void => {
      const regionStart = relativeRow + region.row;
      const regionEnd = regionStart + region.height;
      const clippedStart = Math.max(start, regionStart);
      const clippedEnd = Math.min(end, regionEnd);
      if (clippedEnd <= clippedStart) return;
      const clippedRows = clippedStart - regionStart;
      const visibleRegionRow = clippedStart - start;
      context.publish({
        ...region,
        row: clippedStart - start,
        height: clippedEnd - clippedStart,
        handlePointer: (intent): void => {
          if (intent.kind === "drag" && intent.phase === "move") {
            const viewportRow = visibleRegionRow + intent.row;
            if (viewportRow < 0) onDragEdge?.(-1);
            else if (viewportRow >= end - start) onDragEdge?.(1);
          }
          region.handlePointer(
            clippedRows === 0 ? intent : shiftPointerIntent(intent, clippedRows),
          );
        },
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      windowedContext(context.offset(0, columns), start, end, relativeRow + rows, onDragEdge),
    setBounds: (bounds, anchor): void =>
      context.offset(relativeRow - start).setBounds?.(bounds, anchor),
  };
}

function pointerPolicyRank(policy: PointerPolicy | undefined): number {
  if (policy === "full") return 2;
  if (policy === "click-only") return 1;
  return 0;
}

/** Fixed-row viewport with explicit dimensions and top-based scroll ownership. */
export class ScrollFrame implements Component {
  private readonly child: Component | undefined;
  private readonly childOwnership: ComponentOwnership | undefined;
  private readonly lines: VirtualizedLines | undefined;
  private readonly id: string;
  private readonly scrollbar: ScrollbarMode;
  private readonly scrollbarTheme: ScrollViewTheme | undefined;
  private readonly trackChar: string | undefined;
  private readonly thumbChar: string | undefined;
  private readonly ellipsis: string | undefined;
  private readonly emptyState: ScrollFrameMessage | undefined;
  private readonly overflowHint: ScrollFrameMessage | undefined;
  private columnsValue: number;
  private rowsValue: number;
  private offsetValue = 0;
  private scrollbarGrabOffset = 0;
  private disposed = false;
  private readonly inactiveCancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => false,
    settle: () => {},
  };
  readonly inputLayer: TuiInputLayer;

  constructor(options: ScrollFrameOptions) {
    this.columnsValue = extent(options.columns);
    this.rowsValue = extent(options.rows);
    this.id = options.id ?? "scroll-frame";
    this.scrollbar = scrollbarMode(options.scrollbar);
    this.scrollbarTheme = options.scrollbarTheme;
    this.trackChar = options.trackChar;
    this.thumbChar = options.thumbChar;
    this.ellipsis = options.ellipsis;
    this.emptyState = options.emptyState;
    this.overflowHint = options.overflowHint;
    if (options.child !== undefined) {
      this.child = options.child;
      this.childOwnership = options.childOwnership;
      this.lines = undefined;
    } else {
      this.child = undefined;
      this.childOwnership = undefined;
      this.lines = isVirtualizedLines(options.lines)
        ? options.lines
        : virtualizedLinesFromArray(options.lines);
    }

    const inputLayer: TuiInputLayer = {
      pointerPolicy: "click-only",
      directPointer: true,
      handleInput: (event): void => this.handleTypedInput(event),
    };
    Object.defineProperty(inputLayer, "pointerPolicy", {
      enumerable: true,
      get: (): PointerPolicy => this.effectivePointerPolicy,
    });
    this.inputLayer = inputLayer;
  }

  get columns(): number {
    return this.columnsValue;
  }

  get rows(): number {
    return this.rowsValue;
  }

  get scrollOffset(): number {
    this.reconcileOffset();
    return this.offsetValue;
  }

  get maxScrollOffset(): number {
    return this.resolveLayout().maxOffset;
  }

  get cancelClaim(): CancelClaim {
    return this.child?.cancelClaim ?? this.inactiveCancelClaim;
  }

  get pointerPolicy(): PointerPolicy {
    return this.effectivePointerPolicy;
  }

  get wantsKeyRelease(): boolean | undefined {
    return this.child?.inputLayer?.wantsKeyRelease ?? this.child?.wantsKeyRelease;
  }

  setViewport(columns: number, rows: number): void {
    this.columnsValue = extent(columns);
    this.rowsValue = extent(rows);
    this.reconcileOffset();
  }

  setScrollOffset(offset: number): void {
    const maximum = this.resolveLayout().maxOffset;
    const next = Number.isFinite(offset) ? Math.floor(offset) : 0;
    this.offsetValue = Math.max(0, Math.min(next, maximum));
  }

  scrollBy(delta: number): void {
    const distance = Number.isFinite(delta) ? Math.trunc(delta) : 0;
    this.setScrollOffset(this.offsetValue + distance);
  }

  scrollToStart(): void {
    this.offsetValue = 0;
  }

  scrollToEnd(): void {
    this.offsetValue = this.resolveLayout().maxOffset;
  }

  handleKey(data: string): boolean {
    const layout = this.resolveLayout();
    if (matchesKey(data, "up")) {
      this.scrollBy(-1);
    } else if (matchesKey(data, "down")) {
      this.scrollBy(1);
    } else if (matchesKey(data, "pageUp")) {
      this.scrollBy(-Math.max(1, layout.viewportRows - 1));
    } else if (matchesKey(data, "pageDown")) {
      this.scrollBy(Math.max(1, layout.viewportRows - 1));
    } else if (matchesKey(data, "home")) {
      this.scrollToStart();
    } else if (matchesKey(data, "end")) {
      this.scrollToEnd();
    } else {
      return false;
    }
    return true;
  }

  handleInput(data: string): void {
    if (this.handleKey(data)) return;
    if (this.child?.handleInput !== undefined) {
      this.child.handleInput(data);
      return;
    }
    this.child?.inputLayer?.handleInput({ type: "key", data });
  }

  render(width: number, context?: RenderContext): string[] {
    this.columnsValue = extent(width, this.columnsValue);
    return this.renderCurrent(context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    this.columnsValue = extent(width, this.columnsValue);
    this.rowsValue = extent(rows, this.rowsValue);
    return this.renderCurrent(context);
  }

  getContentRows(): number {
    return this.rowsValue;
  }

  invalidate(): void {
    this.child?.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.childOwnership === "owned") this.child?.dispose?.();
  }

  private get effectivePointerPolicy(): PointerPolicy {
    const childPolicy = this.child?.inputLayer?.pointerPolicy ?? this.child?.pointerPolicy;
    return pointerPolicyRank(childPolicy) > pointerPolicyRank("click-only") ? "full" : "click-only";
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key") {
      if (this.handleKey(event.data)) return;
      if (this.child?.inputLayer !== undefined) {
        this.child.inputLayer.handleInput(event);
      } else {
        this.child?.handleInput?.(event.data);
      }
      return;
    }
    if (event.action === "wheel") {
      this.scrollBy(event.delta);
      return;
    }
    if (this.child?.inputLayer?.directPointer === true) {
      this.child.inputLayer.handleInput(event);
    }
  }

  private renderCurrent(context: RenderContext | undefined): string[] {
    const layout = this.resolveLayout();
    const lines = this.renderVisibleLines(layout, context);
    const viewport = new ScrollView(lines, {
      height: layout.viewportRows,
      scrollbar: layout.showScrollbar ? "always" : "never",
      ...(this.scrollbarTheme === undefined ? {} : { theme: this.scrollbarTheme }),
      ...(this.trackChar === undefined ? {} : { trackChar: this.trackChar }),
      ...(this.thumbChar === undefined ? {} : { thumbChar: this.thumbChar }),
      ...(this.ellipsis === undefined ? {} : { ellipsis: this.ellipsis }),
    });
    viewport.setScrollOffset(this.offsetValue);
    const body = viewport.render(layout.columns);
    this.publishPointerRegions(context, layout);
    if (!layout.showHint) return body;
    return [...body, fitLine(this.message(this.overflowHint, this.state(layout)), layout.columns)];
  }

  private renderVisibleLines(
    layout: ScrollFrameLayout,
    context: RenderContext | undefined,
  ): VirtualizedLines {
    if (layout.contentRows === 0) {
      const empty = this.message(this.emptyState, this.state(layout));
      return empty === "" ? virtualizedLinesFromArray([]) : virtualizedLinesFromArray([empty]);
    }
    if (this.lines !== undefined) return this.lines;
    const child = this.child;
    if (child === undefined) return virtualizedLinesFromArray([]);
    const end = this.offsetValue + layout.viewportRows;
    const childContext =
      context === undefined
        ? undefined
        : windowedContext(context, this.offsetValue, end, 0, (direction) =>
            this.scrollBy(direction),
          );
    const rendered =
      child.renderViewport === undefined
        ? context === undefined && layout.materialized !== undefined
          ? layout.materialized
          : child.render(Math.max(1, layout.contentColumns), childContext)
        : child.renderViewport(Math.max(1, layout.contentColumns), end, childContext);
    const visible = rendered.slice(this.offsetValue, end);
    return {
      length: layout.contentRows,
      lineAt: (index): string | undefined => visible[index - this.offsetValue],
    };
  }

  private resolveLayout(): ScrollFrameLayout {
    const columns = this.columnsValue;
    const rows = this.rowsValue;
    let viewportRows = rows;
    let measured = this.measureForViewport(columns, viewportRows);
    const showHint = this.overflowHint !== undefined && measured.rows > viewportRows && rows > 1;
    if (showHint) {
      viewportRows = rows - 1;
      measured = this.measureForViewport(columns, viewportRows);
    }
    const maxOffset = Math.max(0, measured.rows - viewportRows);
    this.offsetValue = Math.max(0, Math.min(this.offsetValue, maxOffset));
    return {
      columns,
      contentColumns: measured.contentColumns,
      contentRows: measured.rows,
      viewportRows,
      maxOffset,
      showHint,
      showScrollbar: measured.showScrollbar,
      ...(measured.materialized === undefined ? {} : { materialized: measured.materialized }),
    };
  }

  private measureForViewport(
    columns: number,
    viewportRows: number,
  ): ContentMeasurement & { readonly contentColumns: number; readonly showScrollbar: boolean } {
    const full = this.measureContent(Math.max(1, columns));
    const showScrollbar =
      columns > 0 &&
      (this.scrollbar === "always" || (this.scrollbar === "auto" && full.rows > viewportRows));
    if (!showScrollbar) return { ...full, contentColumns: columns, showScrollbar };
    const contentColumns = Math.max(0, columns - 1);
    const compact = this.measureContent(Math.max(1, contentColumns));
    return { ...compact, contentColumns, showScrollbar };
  }

  private measureContent(columns: number): ContentMeasurement {
    if (this.lines !== undefined) return { rows: extent(this.lines.length) };
    const child = this.child;
    if (child === undefined) return { rows: 0 };
    const reported = child.getContentRows?.(columns);
    if (reported !== undefined) return { rows: extent(reported) };
    const virtualized = child.getContentLines?.(columns);
    if (virtualized !== undefined) return { rows: extent(virtualized.length) };
    const materialized = child.render(columns);
    return { rows: materialized.length, materialized };
  }

  private publishPointerRegions(
    context: RenderContext | undefined,
    layout: ScrollFrameLayout,
  ): void {
    if (
      context === undefined ||
      layout.columns === 0 ||
      layout.viewportRows === 0 ||
      layout.maxOffset === 0
    ) {
      return;
    }
    context.publish({
      id: `${this.id}-viewport`,
      column: 0,
      row: 0,
      width: layout.columns,
      height: layout.viewportRows,
      wheelOnly: true,
      handlePointer: (intent): void => {
        if (intent.kind === "scroll") this.scrollBy(intent.delta);
      },
    });
    if (!layout.showScrollbar) return;
    const geometry = scrollbarGeometry(layout.contentRows, layout.viewportRows);
    const thumbStart = thumbStartForTopOffset(this.offsetValue, geometry);
    const moveScrollbar = (row: number): void => {
      this.scrollbarGrabOffset = Math.min(
        this.scrollbarGrabOffset,
        Math.max(0, geometry.thumbSize - 1),
      );
      this.setScrollOffset(topOffsetForThumbStart(row - this.scrollbarGrabOffset, geometry));
    };
    context.publish({
      id: `${this.id}-scrollbar`,
      captureKey: `${this.id}-scrollbar`,
      column: layout.columns - 1,
      row: 0,
      width: 1,
      height: layout.viewportRows,
      clickOnly: true,
      supportsDrag: true,
      handlePointer: (intent): void => {
        if (intent.kind === "scroll") {
          this.scrollBy(intent.delta);
          return;
        }
        if (intent.kind === "activate") {
          const overThumb =
            intent.row >= thumbStart && intent.row < thumbStart + geometry.thumbSize;
          this.scrollbarGrabOffset = overThumb
            ? intent.row - thumbStart
            : Math.floor(geometry.thumbSize / 2);
          moveScrollbar(intent.row);
        } else if (intent.kind === "drag") {
          moveScrollbar(intent.row);
        }
      },
    });
  }

  private state(layout: ScrollFrameLayout): ScrollFrameState {
    return {
      columns: layout.columns,
      viewportRows: layout.viewportRows,
      contentRows: layout.contentRows,
      offset: this.offsetValue,
      maxOffset: layout.maxOffset,
      canScrollUp: this.offsetValue > 0,
      canScrollDown: this.offsetValue < layout.maxOffset,
    };
  }

  private message(message: ScrollFrameMessage | undefined, state: ScrollFrameState): string {
    return typeof message === "function" ? message(state) : (message ?? "");
  }

  private reconcileOffset(): void {
    this.resolveLayout();
  }
}
