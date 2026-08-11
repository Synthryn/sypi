import type { PointerIntent, RenderContext } from "../pointer-regions.ts";
import type { Component } from "../tui.ts";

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
  };
}

/**
 * Stable app frame with one elastic middle region.  The caller owns content;
 * this component owns only row allocation, so prompt controls never drift with
 * transcript growth.
 */
export class ViewportLayout implements Component {
  /** Rows reserved for the elastic region before the leading surface gets
   *  its share, so a streamed transcript stays visible on short viewports
   *  (20x8) where home + composer + footer would otherwise consume the frame. */
  private static readonly ELASTIC_MIN_ROWS = 2;

  private readonly leading: Component;
  private readonly elastic: Component;
  private readonly trailing: Component;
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
    const trailingLines = this.trailing.render(width);
    const trailingStart = Math.max(0, trailingLines.length - height);
    const visibleTrailing = trailingLines.slice(trailingStart);
    const elasticLines = this.elastic.render(width);
    // Reserve rows for real elastic content before the leading surface:
    // the leading (home) header is informational and may clip, but a
    // streamed message must stay on screen even on an 8-row viewport.
    const reserve = this.hasElasticContent
      ? Math.max(0, Math.min(ViewportLayout.ELASTIC_MIN_ROWS, height - visibleTrailing.length))
      : 0;
    const leadingBudget = Math.max(0, height - visibleTrailing.length - reserve);
    const leadingLines = this.leading.render(width);
    const visibleLeading = leadingLines.slice(0, leadingBudget);
    const elasticBudget = Math.max(0, height - visibleLeading.length - visibleTrailing.length);
    const scrollable = this.elastic as Partial<ScrollableElastic>;
    const requested = scrollable.scrollOffset;
    let scrollOffset = 0;
    let elasticStart = 0;
    let visibleElastic: string[];
    if (typeof this.elastic.renderViewport === "function" && elasticBudget > 0) {
      visibleElastic = this.elastic.renderViewport(width, elasticBudget);
      scrollOffset = scrollable.scrollOffset ?? 0;
      elasticStart = Math.max(0, elasticLines.length - visibleElastic.length - scrollOffset);
    } else {
      scrollOffset =
        requested === undefined
          ? 0
          : Math.max(
              0,
              Math.min(Math.floor(requested), Math.max(0, elasticLines.length - elasticBudget)),
            );
      // Reconcile the stored offset so the next wheel notch continues from the
      // clamped position; a no-op when the offset already fits its window.
      if (scrollOffset !== requested && typeof scrollable.setScrollOffset === "function") {
        scrollable.setScrollOffset(scrollOffset);
      }
      elasticStart = Math.max(0, elasticLines.length - elasticBudget - scrollOffset);
      visibleElastic = elasticLines.slice(elasticStart, elasticStart + elasticBudget);
    }

    if (context !== undefined) {
      // Full-frame wheel surface: header, footer, and composer rows route
      // wheel notches to the elastic scroll so the transcript scrolls no
      // matter where the pointer rests. Published first so any component
      // region (buttons, autocomplete items) hit-tests above it.
      if (this.hasElasticContent && typeof scrollable.scrollBy === "function") {
        context.publish({
          id: "app-frame-scroll",
          column: 0,
          row: 0,
          width,
          height: visibleLeading.length + visibleElastic.length + visibleTrailing.length,
          handlePointer: (intent) => {
            if (intent.kind === "scroll") scrollable.scrollBy?.(intent.delta);
          },
        });
      }
      // Render with structural origins after clipping.  This publishes hit regions
      // at their actual viewport rows rather than their unbounded transcript rows.
      this.leading.render(width, clippedContext(context, 0, visibleLeading.length));
      this.elastic.render(
        width,
        clippedContext(
          context.offset(visibleLeading.length - elasticStart),
          elasticStart,
          elasticStart + visibleElastic.length,
        ),
      );
      this.trailing.render(
        width,
        clippedContext(
          context.offset(visibleLeading.length + visibleElastic.length - trailingStart),
          trailingStart,
          trailingStart + visibleTrailing.length,
        ),
      );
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
