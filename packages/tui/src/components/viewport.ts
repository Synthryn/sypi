import type { PointerIntent, RenderContext } from "../pointer-regions.ts";
import type { Component } from "../tui.ts";
import {
  scrollbarGeometry,
  thumbStartForTopOffset,
  topOffsetForThumbStart,
} from "./scroll-view.ts";

/**
 * Optional scroll state the elastic region exposes so the layout can window
 * it above the live tail (e.g. a chat transcript scrolled back with the wheel).
 */
export interface ScrollableElastic {
  /** Rows scrolled up from the live tail; 0 follows the newest content. */
  readonly scrollOffset: number;
  /** Reconcile the stored offset after the layout clamps it to its window. */
  setScrollOffset(offset: number): void;
  /** One wheel notch routed to this elastic from anywhere over the app frame. */
  scrollBy?(delta: -1 | 1): void;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function contentRowsFor(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** Shift a pointer intent's row without disturbing its kind or column. */
function shiftPointerIntent(intent: PointerIntent, rowDelta: number): PointerIntent {
  return { ...intent, row: intent.row + rowDelta };
}

function clippedContext(
  context: RenderContext,
  start: number,
  end: number,
  relativeRow = 0,
): RenderContext {
  return {
    publish: (region) => {
      const regionStart = relativeRow + region.row;
      const regionEnd = regionStart + region.height;
      const clippedStart = Math.max(start, regionStart);
      const clippedEnd = Math.min(end, regionEnd);
      if (clippedEnd <= clippedStart) return;
      const clipped = clippedStart - regionStart;
      // A top-clipped region receives intents relative to its clipped
      // origin; shift them back so handlers keep content coordinates
      // (a scrolled transcript's selection surface, for example).
      const handlePointer =
        clipped === 0
          ? (intent: PointerIntent): void => region.handlePointer(intent)
          : (intent: PointerIntent): void =>
              region.handlePointer(shiftPointerIntent(intent, clipped));
      context.publish({
        ...region,
        row: region.row + clipped,
        height: clippedEnd - clippedStart,
        handlePointer,
      });
    },
    offset: (rows, columns = 0) =>
      clippedContext(context.offset(rows, columns), start, end, relativeRow + rows),
    setBounds: (bounds, anchor) => context.setBounds?.(bounds, anchor),
  };
}

type RenderContextReplay = (context: RenderContext) => void;

/** Record one render's publications until its visible slice is known. */
function deferredRenderContext(replays: RenderContextReplay[], row = 0, column = 0): RenderContext {
  return {
    publish: (region) => {
      const snapshot = { ...region };
      replays.push((context) => context.offset(row, column).publish(snapshot));
    },
    offset: (rows, columns = 0) => deferredRenderContext(replays, row + rows, column + columns),
    setBounds: (bounds, anchor) => {
      const snapshot = { ...bounds };
      replays.push((context) => context.offset(row, column).setBounds?.(snapshot, anchor));
    },
  };
}

/**
 * Stable app frame with one elastic middle region.  The caller owns content;
 * this component owns only row allocation, so prompt controls never drift with
 * transcript growth.
 */
export class ViewportLayout implements Component {
  private readonly leading: Component;
  private readonly elastic: Component;
  private readonly trailing: Component;
  private scrollbarGrabOffset = 0;
  constructor(leading: Component, elastic: Component, trailing: Component) {
    this.leading = leading;
    this.elastic = elastic;
    this.trailing = trailing;
  }

  invalidate(): void {
    this.leading.invalidate();
    this.elastic.invalidate();
    this.trailing.invalidate();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderViewport(width, Number.MAX_SAFE_INTEGER, context);
  }

  /** Render against current terminal height supplied by the TUI frame owner. */
  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    const height = Math.max(1, Math.floor(rows));
    const trailingReplays: RenderContextReplay[] = [];
    const trailingLines = this.trailing.render(
      width,
      context === undefined ? undefined : deferredRenderContext(trailingReplays),
    );
    const trailingStart = Math.max(0, trailingLines.length - height);
    const visibleTrailing = trailingLines.slice(trailingStart);
    const virtualized =
      typeof this.elastic.renderViewport === "function" &&
      typeof this.elastic.getContentRows === "function";
    const elasticLines = virtualized ? undefined : this.elastic.render(width);
    const contentBudget = Math.max(0, height - visibleTrailing.length);
    const hasElasticContent = this.hasElasticContent;
    let elasticRows = virtualized
      ? hasElasticContent
        ? 0
        : contentRowsFor(this.elastic.getContentRows?.(width) ?? 0)
      : (elasticLines?.length ?? 0);
    let compactElasticRows = elasticRows;
    if (virtualized && hasElasticContent) {
      compactElasticRows = contentRowsFor(
        this.elastic.getContentRows?.(Math.max(1, width - 1)) ?? 0,
      );
      // A narrower viewport cannot require fewer wrapped rows. Measure the
      // full width only when the compact width fits, which keeps overflowing
      // transcripts to one full-text index pass.
      elasticRows =
        compactElasticRows > contentBudget
          ? compactElasticRows
          : contentRowsFor(this.elastic.getContentRows?.(width) ?? 0);
    }
    // Once the elastic owns real content, satisfy its visible demand before
    // informational leading chrome. The home surface progressively clips as
    // chat grows and disappears when the transcript fills the available frame.
    const leadingLines = this.leading.render(width);
    let elasticDemand = hasElasticContent ? Math.min(elasticRows, contentBudget) : 0;
    let leadingBudget = Math.max(0, contentBudget - elasticDemand);
    let visibleLeading = leadingLines.slice(0, leadingBudget);
    let elasticBudget = Math.max(0, contentBudget - visibleLeading.length);
    const scrollable = this.elastic as Partial<ScrollableElastic>;
    const requested = scrollable.scrollOffset;
    let scrollOffset = 0;
    let elasticStart = 0;
    let visibleElastic: string[];
    let maxScrollOffset = 0;
    let scrollbarContentRows = elasticRows;
    if (typeof this.elastic.renderViewport === "function" && elasticBudget > 0) {
      if (virtualized) {
        // The row count was measured at the final content width; no full line
        // array is needed before the elastic windows its visible slice.
        scrollbarContentRows = elasticRows;
        maxScrollOffset = Math.max(0, scrollbarContentRows - elasticBudget);
        const requestedOffset = scrollable.scrollOffset ?? 0;
        scrollOffset = clamp(Math.floor(requestedOffset), 0, maxScrollOffset);
        if (scrollOffset !== requestedOffset && typeof scrollable.setScrollOffset === "function") {
          scrollable.setScrollOffset(scrollOffset);
        }
        elasticStart = Math.max(0, scrollbarContentRows - elasticBudget - scrollOffset);
        visibleElastic = this.elastic.renderViewport(
          width,
          elasticBudget,
          context?.offset(visibleLeading.length),
        );
      } else {
        visibleElastic = this.elastic.renderViewport(width, elasticBudget);
        scrollOffset = scrollable.scrollOffset ?? 0;
        elasticStart = Math.max(
          0,
          (elasticLines?.length ?? 0) - visibleElastic.length - scrollOffset,
        );
        const contentWidth = Math.max(1, width - 1);
        maxScrollOffset = Math.max(0, this.elastic.render(contentWidth).length - elasticBudget);
        scrollbarContentRows = maxScrollOffset + elasticBudget;
      }
    } else {
      maxScrollOffset = Math.max(0, elasticRows - elasticBudget);
      scrollOffset =
        requested === undefined ? 0 : Math.max(0, Math.min(Math.floor(requested), maxScrollOffset));
      // Reconcile the stored offset so the next wheel notch continues from the
      // clamped position; a no-op when the offset already fits its window.
      if (scrollOffset !== requested && typeof scrollable.setScrollOffset === "function") {
        scrollable.setScrollOffset(scrollOffset);
      }
      elasticStart = Math.max(0, elasticRows - elasticBudget - scrollOffset);
      visibleElastic = (elasticLines ?? []).slice(elasticStart, elasticStart + elasticBudget);
    }

    const frameHeight = visibleLeading.length + visibleElastic.length + visibleTrailing.length;

    if (context !== undefined) {
      // Full-frame wheel surface: header, footer, and composer rows route
      // wheel notches to the elastic scroll so the transcript scrolls no
      // matter where the pointer rests. Published first so any component
      // region (buttons, autocomplete items) hit-tests above it.
      if (hasElasticContent && typeof scrollable.scrollBy === "function") {
        context.publish({
          id: "app-frame-scroll",
          column: 0,
          row: 0,
          width,
          height: frameHeight,
          wheelOnly: true,
          handlePointer: (intent) => {
            // Pointer delta follows screen direction (-1 is wheel up), while
            // tail-relative offsets grow toward older transcript content.
            if (intent.kind === "scroll") {
              scrollable.scrollBy?.(intent.delta === -1 ? 1 : -1);
            }
          },
        });
      }
      // Render with structural origins after clipping.  This publishes hit regions
      // at their actual viewport rows rather than their unbounded transcript rows.
      this.leading.render(width, clippedContext(context, 0, visibleLeading.length));
      if (!virtualized) {
        this.elastic.render(
          width,
          clippedContext(
            context.offset(visibleLeading.length - elasticStart),
            elasticStart,
            elasticStart + visibleElastic.length,
          ),
        );
      }
      const trailingContext = clippedContext(
        context.offset(visibleLeading.length + visibleElastic.length - trailingStart),
        trailingStart,
        trailingStart + visibleTrailing.length,
      );
      for (const replay of trailingReplays) replay(trailingContext);
      if (
        hasElasticContent &&
        width > 0 &&
        visibleElastic.length > 0 &&
        maxScrollOffset > 0 &&
        typeof scrollable.setScrollOffset === "function"
      ) {
        const geometry = scrollbarGeometry(scrollbarContentRows, visibleElastic.length);
        const thumbStart = thumbStartForTopOffset(geometry.maxOffset - scrollOffset, geometry);
        const moveScrollbar = (row: number): void => {
          this.scrollbarGrabOffset = Math.min(
            this.scrollbarGrabOffset,
            Math.max(0, geometry.thumbSize - 1),
          );
          scrollable.setScrollOffset?.(
            geometry.maxOffset - topOffsetForThumbStart(row - this.scrollbarGrabOffset, geometry),
          );
        };
        context.publish({
          id: "app-viewport-scrollbar",
          captureKey: "app-viewport-scrollbar",
          column: width - 1,
          row: visibleLeading.length,
          width: 1,
          height: visibleElastic.length,
          wheelOnly: true,
          clickOnly: true,
          supportsDrag: true,
          handlePointer: (intent) => {
            if (intent.kind === "scroll") {
              scrollable.scrollBy?.(intent.delta === -1 ? 1 : -1);
              return;
            }
            if (intent.kind === "activate") {
              const overThumb =
                intent.row >= thumbStart && intent.row < thumbStart + geometry.thumbSize;
              this.scrollbarGrabOffset = overThumb
                ? intent.row - thumbStart
                : Math.floor(geometry.thumbSize / 2);
              moveScrollbar(intent.row);
              return;
            }
            if (intent.kind === "drag") {
              moveScrollbar(intent.row);
              if (intent.phase === "end") this.scrollbarGrabOffset = 0;
            }
          },
        });
      }
    }

    return [...visibleLeading, ...visibleElastic, ...visibleTrailing];
  }

  /**
   * Optional capability: the elastic may report whether it holds real content
   * (vs. an empty placeholder) so the layout reserves rows for it. Absent or
   * false, the leading surface keeps today's full share.
   */
  private get hasElasticContent(): boolean {
    const elastic = this.elastic as { hasContent?: () => boolean };
    return typeof elastic.hasContent === "function" && elastic.hasContent();
  }
}
