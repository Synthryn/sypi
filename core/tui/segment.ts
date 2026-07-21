/**
 * jardopi-core/tui/segment — a priority-ranked statusline registry (T-338).
 *
 * The oh-my-pi segment pattern, owned in core: callers `register` providers that
 * each return a styled `text` plus a `priority`, and `render` composes the live
 * ones into a single separator-joined line. When the line will not fit, the
 * lowest-priority segments drop first (ties break right-to-left, the statusline
 * reading order) until it does; the last survivor is kept and truncated rather
 * than blanking the bar. A provider returning `undefined` contributes nothing
 * that frame, so a segment appears only when it has something to say.
 *
 * `fit` is the pure geometry half — the surviving segments for a width, testable
 * without a theme — and `render` paints them. With no live segments the bar
 * renders its named empty state (doctrine §2). This is the composition engine;
 * migrating jardopi-statusline onto it is a separate change (T-340).
 */
import type { Fg } from "../card.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";
import type { StyledText } from "./span.ts";
import { renderSpans, styledWidth } from "./span.ts";

/** One composed segment: its styled text and drop priority (higher survives). */
export interface SegmentSpec {
  readonly text: StyledText;
  readonly priority: number;
  /**
   * A sticky segment is a floor width degradation never drops (a statusline's
   * cost/cache/first-provider cells). When only sticky segments remain and the
   * line still overflows, they are kept and the survivors are truncated rather
   * than dropping below the floor.
   */
  readonly sticky?: boolean;
}

/** A registered segment source — returns its spec, or undefined to show nothing. */
export type SegmentProvider = () => SegmentSpec | undefined;

export interface SegmentBarOptions {
  /** Styled separator drawn between segments (default " · "). */
  readonly separator?: StyledText;
  /** Line shown when no segment is live — name the surface, not a blank bar. */
  readonly empty?: StyledText;
}

export interface SegmentBar {
  /** Add a provider; segments compose in registration order. */
  register(provider: SegmentProvider): void;
  /** Surviving segments for `width`, registration order (drop lowest priority first, sticky never). */
  fit(width: number): readonly SegmentSpec[];
  /** The composed, painted line for `width`, or the empty state. */
  render(width: number, fg: Fg): string;
}

/**
 * Index of the droppable segment to drop next: lowest priority, rightmost on a
 * tie. Sticky segments are the floor and are never chosen; `-1` means only
 * sticky segments remain, so the caller stops dropping.
 */
function lowestDroppable(specs: readonly SegmentSpec[]): number {
  let pick = -1;
  for (let i = 0; i < specs.length; i += 1) {
    const here = specs[i];
    if (here === undefined || here.sticky === true) continue;
    const best = pick >= 0 ? specs[pick] : undefined;
    if (best === undefined || here.priority <= best.priority) pick = i;
  }
  return pick;
}

/** Composed width of `specs` joined by a separator of `sepWidth` columns. */
function composedWidth(specs: readonly SegmentSpec[], sepWidth: number): number {
  const content = specs.reduce((acc, spec) => acc + styledWidth(spec.text), 0);
  return content + Math.max(0, specs.length - 1) * sepWidth;
}

/** Create a segment bar. Register providers, then `render` at the live width. */
export function createSegmentBar(options: SegmentBarOptions = {}): SegmentBar {
  const separator = options.separator ?? " · ";
  const empty = options.empty ?? "no segments";
  const sepWidth = styledWidth(separator);
  const providers: SegmentProvider[] = [];
  const fit = (width: number): readonly SegmentSpec[] => {
    const live = providers
      .map((provider) => provider())
      .filter((spec): spec is SegmentSpec => spec !== undefined);
    while (live.length > 1 && composedWidth(live, sepWidth) > width) {
      const drop = lowestDroppable(live);
      if (drop < 0) break; // only sticky segments left — hold the floor, render truncates
      live.splice(drop, 1);
    }
    return live;
  };
  return {
    register(provider: SegmentProvider): void {
      providers.push(provider);
    },
    fit,
    render(width: number, fg: Fg): string {
      const live = fit(width);
      if (live.length === 0) {
        const line = renderSpans(empty, fg);
        return visibleWidth(line) > width ? truncateToWidth(line, width, "…") : line;
      }
      const pieces: StyledText[] = [];
      live.forEach((spec, i) => {
        if (i > 0) pieces.push(separator);
        pieces.push(spec.text);
      });
      const line = renderSpans(pieces, fg);
      return visibleWidth(line) > width ? truncateToWidth(line, width, "…") : line;
    },
  };
}
