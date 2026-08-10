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
  renderPane: (width: number) => readonly string[],
): string[] | undefined {
  if (width < 70) return undefined;
  const leftWidth = Math.max(28, Math.min(40, Math.floor(width * 0.35)));
  const rightWidth = Math.max(1, width - leftWidth - 3);
  const bodyBudget = Math.max(2, viewport - headerRows - footerRows - 1);
  const left = renderList(leftWidth, bodyBudget, context?.offset(headerRows));
  const rightWrapped = renderPane(rightWidth).flatMap((line) => wrapTextWithAnsi(line, rightWidth));
  const right =
    rightWrapped.length <= bodyBudget
      ? rightWrapped
      : [
          ...rightWrapped.slice(0, Math.max(0, bodyBudget - 3)),
          fg("dim", "  … details continue below"),
          ...rightWrapped.slice(-2),
        ].slice(0, bodyBudget);
  return Array.from({ length: Math.max(left.length, right.length, 1) }, (_, index) => {
    const leftLine = left[index] ?? "";
    const rightLine = right[index] ?? "";
    return `${truncateToWidth(leftLine, leftWidth, "")}${" ".repeat(
      Math.max(0, leftWidth - visibleWidth(leftLine)),
    )} ${fg("dim", "│")} ${truncateToWidth(rightLine, rightWidth, "")}`;
  });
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
  readonly renderPane: (width: number) => readonly string[];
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
  );
  if (splitBody !== undefined) return [...header, ...splitBody, "", ...footer];

  const pane = renderPane(width);
  const chrome = headerRows + 3 + footer.length; // header, divider, its blank, footer's blank
  const paneShown = pane.slice(0, Math.max(0, viewport - chrome - 2));
  const listBudget = Math.max(2, viewport - chrome - paneShown.length);
  const list = renderList(width, listBudget, browse ? context?.offset(headerRows) : undefined);
  return [...header, ...list, fg("dim", divider.repeat(width)), "", ...paneShown, "", ...footer];
}
