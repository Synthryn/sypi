import {
  View as NativeView,
  type StyleClassName,
  type UICommonProps,
  type UIElement,
  type UIStyle,
} from "@sytui/jsx";

import { mergeLayout, withRole } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import type { TextProps } from "./component-types.ts";

/** Maximum number of inline runs admitted by one RichText surface. */
export const MAX_RICH_TEXT_RUNS = 512;
/** Maximum UTF-16 code units retained by one RichText surface. */
export const MAX_RICH_TEXT_LENGTH = 1_000_000;

export interface RichTextRun {
  readonly text: string;
  readonly className?: StyleClassName;
  readonly style?: UIStyle;
  readonly tone?: TextProps["tone"];
}

export interface RichTextProps extends UICommonProps {
  readonly label?: string;
  readonly runs: readonly RichTextRun[];
}

/**
 * Compose bounded inline text runs without introducing a second renderer.
 * Each run is a normal Text node, so themes, utility classes, Unicode width,
 * clipping, and semantic frame output stay on the canonical JSX path.
 */
export function RichText(props: RichTextProps): UIElement {
  const { children, label = "rich text", runs, ...rest } = props;
  const admittedRuns = admitRuns(runs);
  return NativeView(
    cleanProps({
      ...rest,
      children: [
        ...admittedRuns.map((run) =>
          Text({
            text: run.text,
            ...(run.className === undefined ? {} : { className: run.className }),
            ...(run.style === undefined ? {} : { style: run.style }),
            ...(run.tone === undefined ? {} : { tone: run.tone }),
          }),
        ),
        ...(children === undefined ? [] : [children]),
      ],
      label,
      style: mergeLayout(rest.style, { direction: "row", overflow: "clip" }),
      semantics: withRole(rest.semantics, "document", label),
    }),
  );
}

function admitRuns(runs: readonly RichTextRun[]): readonly RichTextRun[] {
  if (runs.length > MAX_RICH_TEXT_RUNS) {
    throw new RangeError(`RichText accepts at most ${MAX_RICH_TEXT_RUNS} runs`);
  }
  let length = 0;
  for (const run of runs) {
    length += run.text.length;
    if (length > MAX_RICH_TEXT_LENGTH) {
      throw new RangeError(`RichText accepts at most ${MAX_RICH_TEXT_LENGTH} UTF-16 code units`);
    }
  }
  return runs;
}
