import type { CatalogueComponent } from "./component-types.ts";
import {
  ScrollArea as NativeScrollArea,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UILayoutStyle,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import type { VirtualizationController } from "@sytui/controllers";
import { createActionBinding } from "./actions.ts";
import { disableBindings } from "./component-helpers.ts";

/** Scene scroll coordinates use the contract's bounded cell dimension. */
export const MAX_SCROLL_OFFSET = 1_000_000;
/** Keep scrollbar arithmetic comfortably inside the terminal-cell contract. */
export const MAX_SCROLLBAR_TRACK = 32_768;

export interface ScrollBarGeometry {
  readonly contentSize: number;
  readonly viewportSize: number;
  readonly trackSize: number;
  readonly thumbSize: number;
  readonly thumbStart: number;
  readonly maxThumbStart: number;
  readonly maxOffset: number;
  /** Small viewports use a one-cell thumb and track clicks as a safe fallback. */
  readonly narrow: boolean;
}

export interface ScrollBarModel {
  readonly geometry: ScrollBarGeometry;
  readonly contentSize: number;
  readonly viewportSize: number;
  readonly offset: number;
  readonly maxOffset: number;
  readonly canScrollUp: boolean;
  readonly canScrollDown: boolean;
  /** Return a new immutable model at a bounded logical offset. */
  readonly scrollTo: (offset: number) => ScrollBarModel;
  readonly scrollBy: (delta: number) => ScrollBarModel;
  readonly pageUp: () => ScrollBarModel;
  readonly pageDown: () => ScrollBarModel;
  readonly home: () => ScrollBarModel;
  readonly end: () => ScrollBarModel;
  /** Page toward the clicked track cell; clicking the thumb is a no-op. */
  readonly trackPage: (trackPosition: number) => ScrollBarModel;
  /** Move the thumb while preserving the pointer's grab offset. */
  readonly dragThumb: (trackPosition: number, grabOffset?: number) => ScrollBarModel;
}

export interface ScrollBarOptions {
  readonly contentSize: number;
  readonly viewportSize: number;
  readonly offset?: number;
  /** Defaults to viewportSize; callers can reserve a shorter visual track. */
  readonly trackSize?: number;
}

/**
 * Build an immutable, bounded scrollbar state machine for keyboard and mouse
 * surfaces. It deliberately does not schedule renders: callers can replace
 * the model only when an action changes the logical offset, so pointer motion
 * over an idle thumb never causes redraw work.
 */
export function createScrollBarModel(options: ScrollBarOptions): ScrollBarModel {
  const contentSize = boundedDimension(options.contentSize);
  const viewportSize = boundedDimension(options.viewportSize);
  const trackSize = boundedTrack(options.trackSize ?? viewportSize);
  const maxOffset = Math.max(0, contentSize - viewportSize);
  const pageSize = Math.max(1, viewportSize);

  const geometryFor = (offset: number): ScrollBarGeometry => {
    const narrow = trackSize > 0 && trackSize < 3;
    const thumbSize =
      trackSize === 0
        ? 0
        : maxOffset === 0
          ? trackSize
          : narrow
            ? 1
            : Math.max(
                1,
                Math.min(trackSize, Math.floor((trackSize * viewportSize) / contentSize)),
              );
    const maxThumbStart = Math.max(0, trackSize - thumbSize);
    const thumbStart = offsetToThumbStart(offset, maxOffset, maxThumbStart);
    return Object.freeze({
      contentSize,
      viewportSize,
      trackSize,
      thumbSize,
      thumbStart,
      maxThumbStart,
      maxOffset,
      narrow,
    });
  };

  const create = (offset: number): ScrollBarModel => {
    const boundedOffset = boundedScrollOffset(offset, maxOffset);
    const geometry = geometryFor(boundedOffset);
    let model: ScrollBarModel;
    const transition = (nextOffset: number): ScrollBarModel =>
      boundedScrollOffset(nextOffset, maxOffset) === boundedOffset ? model : create(nextOffset);
    model = {
      geometry,
      contentSize,
      viewportSize,
      offset: boundedOffset,
      maxOffset,
      canScrollUp: boundedOffset > 0,
      canScrollDown: boundedOffset < maxOffset,
      scrollTo: (nextOffset) => transition(nextOffset),
      scrollBy: (delta) => transition(stepOffset(boundedOffset, delta, maxOffset)),
      pageUp: () => transition(boundedOffset - pageSize),
      pageDown: () => transition(boundedOffset + pageSize),
      home: () => transition(0),
      end: () => transition(maxOffset),
      trackPage: (trackPosition) =>
        geometry.trackSize === 0 ||
        (trackPosition >= geometry.thumbStart &&
          trackPosition < geometry.thumbStart + geometry.thumbSize)
          ? model
          : trackPosition < geometry.thumbStart
            ? transition(boundedOffset - pageSize)
            : transition(boundedOffset + pageSize),
      dragThumb: (trackPosition, grabOffset = 0) => {
        const boundedGrabOffset = Math.min(
          Math.max(0, Math.floor(grabOffset)),
          Math.max(0, geometry.thumbSize - 1),
        );
        const thumbStart = boundedTrackPosition(trackPosition) - boundedGrabOffset;
        return transition(thumbStartToOffset(thumbStart, geometry.maxThumbStart, maxOffset));
      },
    };
    return Object.freeze(model);
  };

  return create(options.offset ?? 0);
}

/**
 * Calculates the bounded scroll origin that places an active composite row at
 * the top of its materialized window. Composite surfaces intentionally keep
 * the active row in the admitted window; this helper makes their physical
 * placement use the same clamped arithmetic for short and long sources.
 */
export function boundedCompositeActiveOffset(
  totalItems: number,
  start: number,
  end: number,
  activeIndex: number,
  rowHeight: number | ((index: number) => number),
  leadingRows = 0,
  revealWhenAllMaterialized = true,
): number {
  if (
    !Number.isSafeInteger(totalItems) ||
    totalItems <= 0 ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > totalItems ||
    !Number.isSafeInteger(activeIndex) ||
    activeIndex < start ||
    activeIndex >= end
  ) {
    return 0;
  }
  if (!revealWhenAllMaterialized && start === 0 && end === totalItems) return 0;
  const prefix = boundedRows(leadingRows);
  let offset = prefix;
  if (typeof rowHeight === "number") {
    offset += (activeIndex - start) * boundedRows(rowHeight);
  } else {
    for (let index = start; index < activeIndex; index += 1) {
      offset += boundedRows(rowHeight(index));
      if (offset >= MAX_SCROLL_OFFSET) return MAX_SCROLL_OFFSET;
    }
  }
  return Number.isSafeInteger(offset)
    ? Math.min(MAX_SCROLL_OFFSET, Math.max(0, offset))
    : MAX_SCROLL_OFFSET;
}

export interface ScrollAreaProps extends UICommonProps {
  readonly label?: string;
  readonly offsetColumn?: number;
  readonly offsetRow?: number;
  /** Optional bounded scroll state; the snapshot is projected into offsets. */
  readonly controller?: VirtualizationController;
  /** Optional immutable scrollbar state for paging, Home/End, and thumb drag. */
  readonly scrollbar?: ScrollBarModel;
  /** Command registered by the application for wheel and arrow scrolling. */
  readonly scrollCommandId?: string;
}

/** A focusable, wheel-aware scroll surface backed by an optional controller. */
export const ScrollArea: CatalogueComponent<ScrollAreaProps> = (
  props: ScrollAreaProps,
): UIElement => {
  const {
    children,
    label = "scroll area",
    offsetColumn = 0,
    offsetRow = 0,
    controller,
    scrollbar,
    scrollCommandId = "virtualization.scroll",
    bindings,
    ...rest
  } = props;
  const disabled = rest.style?.interaction?.disabled === true;
  const row = controller?.snapshot.offset ?? scrollbar?.offset ?? offsetRow;
  const routedBindings =
    bindings ?? scrollBindings(scrollCommandId, label, scrollbar !== undefined);
  return NativeScrollArea(
    cleanProps({
      ...rest,
      children,
      offsetColumn: nonNegativeOffset(offsetColumn),
      offsetRow: nonNegativeOffset(row),
      label,
      style: mergeInteraction(
        mergeLayout(rest.style, { direction: "column", overflow: "scroll" }),
        {
          disabled,
          focusable: !disabled,
        },
      ),
      semantics: withRole(
        {
          ...rest.semantics,
          value: rest.semantics?.value ?? scrollValue(nonNegativeOffset(row), scrollbar),
        },
        "region",
        label,
      ),
      bindings: disabled ? disableBindings(routedBindings) : routedBindings,
    }),
  );
};

function scrollBindings(
  commandId: string,
  label: string,
  includeScrollbarRoutes: boolean,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title: `scroll ${label}`,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowUp"]) }),
        Object.freeze({ keys: Object.freeze(["ArrowDown"]) }),
        ...(includeScrollbarRoutes
          ? [
              Object.freeze({ keys: Object.freeze(["PageUp"]) }),
              Object.freeze({ keys: Object.freeze(["PageDown"]) }),
              Object.freeze({ keys: Object.freeze(["Home"]) }),
              Object.freeze({ keys: Object.freeze(["End"]) }),
            ]
          : []),
      ]),
      pointerRoutes: Object.freeze([
        Object.freeze({ gesture: "scroll" as const, button: null }),
        ...(includeScrollbarRoutes
          ? [Object.freeze({ gesture: "drag" as const, button: "primary" as const })]
          : []),
      ]),
    }),
  ]);
}

function scrollValue(offset: number, scrollbar: ScrollBarModel | undefined): string {
  if (scrollbar === undefined) return `row ${String(offset)}`;
  return `row ${String(offset)} of ${String(scrollbar.contentSize)}`;
}

function boundedDimension(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_SCROLL_OFFSET, Math.max(0, value)) : 0;
}

function boundedTrack(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_SCROLLBAR_TRACK, Math.max(0, value)) : 0;
}

function boundedScrollOffset(value: number, maxOffset: number): number {
  return Number.isSafeInteger(value) ? Math.min(maxOffset, Math.max(0, value)) : 0;
}

function stepOffset(current: number, delta: number, maxOffset: number): number {
  if (!Number.isSafeInteger(delta)) return current;
  if (delta > 0) return Math.min(maxOffset, current + Math.min(delta, maxOffset - current));
  if (delta < 0) return Math.max(0, current + Math.max(delta, -current));
  return current;
}

function boundedTrackPosition(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_SCROLLBAR_TRACK, Math.max(0, value)) : 0;
}

function offsetToThumbStart(offset: number, maxOffset: number, maxThumbStart: number): number {
  if (maxOffset === 0 || maxThumbStart === 0) return 0;
  return Math.min(maxThumbStart, Math.max(0, Math.round((offset * maxThumbStart) / maxOffset)));
}

function thumbStartToOffset(thumbStart: number, maxThumbStart: number, maxOffset: number): number {
  if (maxThumbStart === 0 || maxOffset === 0) return 0;
  const bounded = Math.min(maxThumbStart, Math.max(0, thumbStart));
  return Math.min(maxOffset, Math.max(0, Math.round((bounded * maxOffset) / maxThumbStart)));
}

function nonNegativeOffset(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_SCROLL_OFFSET, Math.max(0, value)) : 0;
}

function boundedRows(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function mergeLayout(style: UIStyle | undefined, patch: UILayoutStyle): UIStyle {
  return { ...style, layout: { ...style?.layout, ...patch } };
}

function mergeInteraction(
  style: UIStyle | undefined,
  patch: Readonly<{ readonly disabled: boolean; readonly focusable: boolean }>,
): UIStyle {
  const baseStyle = style ?? {};
  return {
    ...baseStyle,
    interaction: {
      ...baseStyle.interaction,
      ...patch,
      pointerEvents: baseStyle.interaction?.pointerEvents ?? "auto",
    },
  };
}

function withRole(
  semantics: Readonly<Omit<UISemantics, "role">> | undefined,
  role: UISemantics["role"],
  fallbackName: string,
): UISemantics {
  return { ...semantics, role, name: semantics?.name ?? fallbackName };
}

function cleanProps(props: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}
