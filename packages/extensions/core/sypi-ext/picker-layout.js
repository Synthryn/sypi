/** sypi-ext/picker-layout — the picker's surface layout assembly. */
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@synthryn/sypi-tui";
export function renderSplitPickerBody(
  width,
  viewport,
  headerRows,
  footerRows,
  fg,
  context,
  renderList,
  renderPane,
) {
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
  return Array.from({ length: Math.max(left.length, right.length, 1) }, (_, index) => {
    const leftLine = left[index] ?? "";
    const rightLine = right[index] ?? "";
    return `${truncateToWidth(leftLine, leftWidth, "")}${" ".repeat(Math.max(0, leftWidth - visibleWidth(leftLine)))} ${fg("dim", "│")} ${truncateToWidth(rightLine, rightWidth, "")}`;
  });
}
/** Keep the pane headline and its final action visible when a state pane overflows. */
function fitPane(lines, budget, fg) {
  if (lines.length <= budget) return [...lines];
  return [...lines.slice(0, Math.max(0, budget - 3)), fg("dim", "  …"), ...lines.slice(-2)].slice(
    0,
    budget,
  );
}
export function renderPickerSurface(options) {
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
  const chrome = headerRows + 3 + footer.length; // header, divider, its blank, footer's blank
  const paneBudget = Math.max(0, viewport - chrome - 2);
  const pane = renderPane(width, paneBudget);
  const paneShown = fitPane(pane, paneBudget, fg);
  const listBudget = Math.max(2, viewport - chrome - paneShown.length);
  const list = renderList(width, listBudget, browse ? context?.offset(headerRows) : undefined);
  return [...header, ...list, fg("dim", divider.repeat(width)), "", ...paneShown, "", ...footer];
}
