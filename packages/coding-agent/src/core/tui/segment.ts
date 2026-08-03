import { truncateToWidth, visibleWidth } from "./width.ts";
import type { BoundTheme, StyledText } from "./span.ts";
import { renderStyledText, styledWidth } from "./span.ts";

export interface SegmentSpec {
  readonly text: StyledText;
  readonly priority: number;
  readonly sticky?: boolean;
}

export type SegmentProvider = () => SegmentSpec | undefined;

export interface SegmentBarOptions {
  readonly separator?: StyledText;
  readonly empty?: StyledText;
}

export interface SegmentBar {
  register(provider: SegmentProvider): void;
  fit(width: number): readonly SegmentSpec[];
  render(width: number, theme: Pick<BoundTheme, "fg" | "bg">): string;
}

function lowestDroppable(segments: readonly SegmentSpec[]): number {
  let selected = -1;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment === undefined || segment.sticky === true) continue;
    const current = selected < 0 ? undefined : segments[selected];
    if (current === undefined || segment.priority <= current.priority) selected = index;
  }
  return selected;
}

function composedWidth(segments: readonly SegmentSpec[], separatorWidth: number): number {
  return (
    segments.reduce((total, segment) => total + styledWidth(segment.text), 0) +
    Math.max(0, segments.length - 1) * separatorWidth
  );
}

/** Compose width-prioritized status segments from registered providers. */
export function createSegmentBar(options: SegmentBarOptions = {}): SegmentBar {
  const separator = options.separator ?? " · ";
  const empty = options.empty ?? "no segments";
  const separatorWidth = styledWidth(separator);
  const providers: SegmentProvider[] = [];
  const fit = (width: number): readonly SegmentSpec[] => {
    const live = providers
      .map((provider) => provider())
      .filter((segment): segment is SegmentSpec => segment !== undefined);
    while (live.length > 1 && composedWidth(live, separatorWidth) > width) {
      const drop = lowestDroppable(live);
      if (drop < 0) break;
      live.splice(drop, 1);
    }
    return live;
  };
  return {
    register(provider): void {
      providers.push(provider);
    },
    fit,
    render(width, theme): string {
      const live = fit(width);
      const content: StyledText =
        live.length === 0
          ? empty
          : live.flatMap((segment, index): readonly StyledText[] =>
              index === 0 ? [segment.text] : [separator, segment.text],
            );
      const line = renderStyledText(content, theme);
      return visibleWidth(line) > width ? truncateToWidth(line, width, "…") : line;
    },
  };
}
