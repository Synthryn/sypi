import { getSelectListTheme, Picker } from "@synthryn/sypi-coding-agent/extension-api";
const MAX_VISIBLE = 12;
const LAYOUT = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 44,
  regionIdPrefix: "select-item",
};
const PICKER_HINT = "↑↓/wheel move · enter/click pick · esc close";
/**
 * Pick one row. The board path mirrors the other extension pickers: an
 * overlay picker whose Esc resolves undefined; the dialog path is the
 * plain select used by hosts without boards.
 */
export async function pickRow(ctx, rows, title, activeIndex) {
  const dialog = async () => {
    const label = await ctx.ui.select(
      title,
      rows.map((row) => row.label),
    );
    return rows.find((row) => row.label === label)?.value;
  };
  if (typeof ctx.ui.runBoard !== "function") return dialog();
  const theme = getSelectListTheme();
  const result = await ctx.ui.runBoard({
    factory: (_tui, _theme, _keybindings, done) => {
      return new Picker({
        items: rows,
        selectedIndex: Math.max(0, Math.min(activeIndex, rows.length - 1)),
        theme,
        layout: LAYOUT,
        maxVisibleRows: MAX_VISIBLE,
        legend: false,
        onSelect: ({ value }) => done(value),
        onCancel: () => done(undefined),
      });
    },
    frame: {
      title,
      size: "medium",
      legend: () => [PICKER_HINT],
      cancelValue: () => undefined,
    },
    dialog,
    headless: () => undefined,
  });
  return result.value;
}
