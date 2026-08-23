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
import type { CatalogueComponent, TextProps } from "./component-types.ts";

/** Maximum number of inline runs admitted by one RichText surface. */
export const MAX_RICH_TEXT_RUNS = 512;
/** Maximum UTF-16 code units retained by one RichText surface. */
export const MAX_RICH_TEXT_LENGTH = 1_000_000;
/** Maximum UTF-16 code units copied into the accessibility value. */
export const MAX_RICH_TEXT_SEMANTIC_VALUE = 4_096;
const MAX_RICH_TEXT_LABEL_LENGTH = 4_096;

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
export const RichText: CatalogueComponent<RichTextProps> = (props: RichTextProps): UIElement => {
  const { children, label = "rich text", runs, ...rest } = props;
  const admittedRuns = admitRuns(runs);
  const safeLabel = boundedText(label, MAX_RICH_TEXT_LABEL_LENGTH, "rich text");
  const semanticValue = boundedText(
    admittedRuns.map((run) => run.text).join(""),
    MAX_RICH_TEXT_SEMANTIC_VALUE,
    "",
  );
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
      label: safeLabel,
      style: mergeLayout(rest.style, { direction: "row", overflow: "clip" }),
      semantics: {
        ...withRole(rest.semantics, "document", safeLabel),
        value: rest.semantics?.value ?? semanticValue,
      },
    }),
  );
};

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

function boundedText(value: string, maximum: number, fallback: string): string {
  const source = value.trim().length === 0 ? fallback : value;
  if (source.length <= maximum) return source;
  const result = source.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}
