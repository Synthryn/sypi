/** sypi-ext/picker-layout — the picker's surface layout assembly. */
import {
  truncateToWidth,
  type RenderContext,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";

import type { Fg } from "./picker-support.ts";

export function renderSplitPickerBody(
  width: number,
  viewport: number,
  headerRows: number,
  footerRows: number,
  fg: Fg,
  context: RenderContext | undefined,
  renderList: (width: number, budget: number, context?: RenderContext) => readonly string[],
  renderPane: (width: number, budget: number) => readonly string[],
  publishPane?: (context: RenderContext, width: number, lines: readonly string[]) => void,
): string[] | undefined {
  // Keep both panes readable at the minimum supported terminal width; the
  // stacked layout gives the inspector more room until the split has a real
  // list and detail column.
  if (width < 88) return undefined;
  const leftWidth = Math.max(28, Math.min(40, Math.floor(width * 0.35)));
  const rightWidth = Math.max(1, width - leftWidth - 3);
  const bodyBudget = Math.max(2, viewport - headerRows - footerRows - 1);
  const left = renderList(leftWidth, bodyBudget, context?.offset(headerRows));
  const rightWrapped = renderPane(rightWidth, bodyBudget).flatMap((line) =>
    wrapTextWithAnsi(line, rightWidth),
  );
  const right = fitPane(rightWrapped, bodyBudget, fg);
  const paneContext = context?.offset(headerRows, leftWidth + 3);
  if (paneContext !== undefined && right.length > 0) {
    publishPane?.(paneContext, rightWidth, right);
  }
  return Array.from({ length: Math.max(left.length, right.length, 1) }, (_, index) => {
    const leftLine = left[index] ?? "";
    const rightLine = right[index] ?? "";
    return `${truncateToWidth(leftLine, leftWidth, "")}${" ".repeat(
      Math.max(0, leftWidth - visibleWidth(leftLine)),
    )} ${fg("dim", "│")} ${truncateToWidth(rightLine, rightWidth, "")}`;
  });
}

/** Keep the pane headline and its final action visible when a state pane overflows. */
function fitPane(lines: readonly string[], budget: number, fg: Fg): string[] {
  if (lines.length <= budget) return [...lines];
  return [...lines.slice(0, Math.max(0, budget - 3)), fg("dim", "  …"), ...lines.slice(-2)].slice(
    0,
    budget,
  );
}

interface PickerSurfaceOptions {
  readonly width: number;
  readonly viewport: number;
  readonly headerRows: number;
  readonly splitHeaderRows: number;
  readonly header: readonly string[];
  readonly footer: readonly string[];
  readonly divider: string;
  readonly fg: Fg;
  readonly context: RenderContext | undefined;
  readonly browse: boolean;
  readonly renderList: (
    width: number,
    budget: number,
    context?: RenderContext,
  ) => readonly string[];
  readonly renderPane: (width: number, budget: number) => readonly string[];
  readonly publishPane?: (context: RenderContext, width: number, lines: readonly string[]) => void;
}

export function renderPickerSurface(options: PickerSurfaceOptions): string[] {
  const {
    width,
    viewport,
    headerRows,
    splitHeaderRows,
    header,
    footer,
    divider,
    fg,
    context,
    browse,
    renderList,
    renderPane,
    publishPane,
  } = options;
  const splitBody = renderSplitPickerBody(
    width,
    viewport,
    splitHeaderRows,
    footer.length,
    fg,
    context,
    (listWidth, budget, listContext) =>
      renderList(listWidth, budget, browse ? listContext : undefined),
    renderPane,
    publishPane,
  );
  if (splitBody !== undefined) return [...header, ...splitBody, "", ...footer];

  const chrome = headerRows + 3 + footer.length; // header, divider, its blank, footer's blank
  const paneBudget = Math.max(0, viewport - chrome - 2);
  const pane = renderPane(width, paneBudget);
  const paneShown = fitPane(pane, paneBudget, fg);
  const listBudget = Math.max(2, viewport - chrome - paneShown.length);
  const list = renderList(width, listBudget, browse ? context?.offset(headerRows) : undefined);
  const paneContext = context?.offset(headerRows + list.length + 2);
  if (paneContext !== undefined && paneShown.length > 0) {
    publishPane?.(paneContext, width, paneShown);
  }
  return [...header, ...list, fg("dim", divider.repeat(width)), "", ...paneShown, "", ...footer];
}
