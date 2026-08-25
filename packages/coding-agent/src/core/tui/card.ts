import { clampLines, truncateToWidth, visibleWidth } from "./width.ts";
import type { LineBuilder } from "./component.ts";
import {
  renderStyledText,
  type BoundTheme,
  type Foreground,
  type StyledText,
  styledWidth,
} from "./span.ts";

const BORDER = {
  topLeft: "╭",
  topRight: "╮",
  bottomLeft: "╰",
  bottomRight: "╯",
  horizontal: "─",
  vertical: "│",
} as const;

export interface CardOptions {
  readonly title: StyledText;
  readonly status?: StyledText;
  readonly body?: readonly StyledText[];
  readonly hint?: string;
  readonly theme: Pick<BoundTheme, "fg" | "bg">;
  readonly panelBackground?: (line: string) => string;
}

/** The card's bottom rule: it carries the hint inline when the hint fits with
 *  room for the corners, and is a plain rule when it does not. Shared so the
 *  string-input and StyledText-input cards cannot drift apart visually. */
function bottomRule(hint: string | undefined, width: number, fg: Foreground): string {
  if (hint !== undefined && visibleWidth(hint) <= width - 6) {
    return fg(
      "dim",
      `${BORDER.bottomLeft}${BORDER.horizontal} ${hint} ${BORDER.horizontal.repeat(width - 5 - visibleWidth(hint))}${BORDER.bottomRight}`,
    );
  }
  return fg(
    "dim",
    `${BORDER.bottomLeft}${BORDER.horizontal.repeat(Math.max(0, width - 2))}${BORDER.bottomRight}`,
  );
}

/** Build a rounded card from pre-rendered text at an exact terminal width. */
export function frameCard(
  header: string,
  body: readonly string[],
  hint: string | undefined,
  width: number,
  foreground: Foreground,
): string[] {
  const shownHeader = truncateToWidth(header, Math.max(1, width - 6), "…");
  const topFill = Math.max(0, width - 5 - visibleWidth(shownHeader));
  const lines = [
    `${foreground("dim", `${BORDER.topLeft}${BORDER.horizontal} `)}${shownHeader} ${foreground("dim", `${BORDER.horizontal.repeat(topFill)}${BORDER.topRight}`)}`,
  ];
  const inner = Math.max(1, width - 4);
  for (const raw of body) {
    const shown = visibleWidth(raw) <= inner ? raw : truncateToWidth(raw, inner, "…");
    const padding = " ".repeat(Math.max(0, inner - visibleWidth(shown)));
    lines.push(
      `${foreground("dim", `${BORDER.vertical} `)}${shown}${padding}${foreground("dim", ` ${BORDER.vertical}`)}`,
    );
  }
  lines.push(bottomRule(hint, width, foreground));
  return lines;
}

function titleOnly(options: CardOptions, width: number): string {
  const maximum = Math.max(1, width - 6);
  const rendered = renderStyledText(options.title, options.theme);
  const shown =
    styledWidth(options.title) <= maximum ? rendered : truncateToWidth(rendered, maximum, "…");
  const fill = Math.max(0, width - 5 - visibleWidth(shown));
  return `${options.theme.fg("dim", `${BORDER.topLeft}${BORDER.horizontal} `)}${shown} ${options.theme.fg("dim", `${BORDER.horizontal.repeat(fill)}${BORDER.topRight}`)}`;
}

function topBorder(options: CardOptions, width: number): string {
  if (options.status !== undefined) {
    const fill = width - 8 - styledWidth(options.title) - styledWidth(options.status);
    if (fill >= 1) {
      return renderStyledText(
        [
          spanDim(`${BORDER.topLeft}${BORDER.horizontal} `),
          options.title,
          spanDim(` ${BORDER.horizontal.repeat(fill)} `),
          options.status,
          spanDim(` ${BORDER.horizontal}${BORDER.topRight}`),
        ],
        options.theme,
      );
    }
  }
  return titleOnly(options, width);
}

function spanDim(text: string): StyledText {
  return { foreground: "dim", content: [text] };
}

function renderCard(options: CardOptions, rawWidth: number): string[] {
  const width = Number.isFinite(rawWidth) ? Math.max(1, Math.floor(rawWidth)) : 1;
  const inner = Math.max(1, width - 4);
  const lines = [topBorder(options, width)];
  for (const bodyLine of options.body ?? []) {
    const rendered = renderStyledText(bodyLine, options.theme);
    const shown = styledWidth(bodyLine) <= inner ? rendered : truncateToWidth(rendered, inner, "…");
    const padding = " ".repeat(Math.max(0, inner - visibleWidth(shown)));
    lines.push(
      `${options.theme.fg("dim", `${BORDER.vertical} `)}${shown}${padding}${options.theme.fg("dim", ` ${BORDER.vertical}`)}`,
    );
  }
  lines.push(bottomRule(options.hint, width, options.theme.fg));
  const painted =
    options.panelBackground === undefined ? lines : lines.map(options.panelBackground);
  return clampLines(painted, width);
}

/** Build a responsive bordered card. Returned lines never exceed requested width. */
export function card(options: CardOptions): LineBuilder {
  return (width) => renderCard(options, width);
}
