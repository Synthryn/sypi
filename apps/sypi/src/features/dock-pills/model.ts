import type { SegmentData, SegmentRender } from "../statusline/segments.ts";

/** One pill: the segment it came from and the text it shows. */
export interface Pill {
  readonly id: string;
  readonly text: string;
}

/** The segments that are always offered; segments only a package adds follow them. */
export const PILL_SEGMENTS = ["jobs", "agents", "todos"] as const;

/** The pill ids in order: the core ones, then the package segments, each once. */
export const pillIds = (contributed: readonly string[]): readonly string[] => [
  ...PILL_SEGMENTS,
  ...contributed.filter((id) => !(PILL_SEGMENTS as readonly string[]).includes(id)),
];

/** Pills for the segments that have text, in the order given; a segment that shows nothing makes no pill. */
export function pillsOf(
  segments: readonly { readonly id: string; readonly render: SegmentRender }[],
  data: SegmentData,
): readonly Pill[] {
  return segments.flatMap(({ id, render }) => {
    const shown = render(data);
    const text = typeof shown === "object" && shown !== null ? shown.text : shown;
    return text === null || text === "" ? [] : [{ id, text }];
  });
}
