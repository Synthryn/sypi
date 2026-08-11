/**
 * A shared row picker for the discovery settings route: one SelectList board
 * over the host's runBoard seam when available, falling back to a plain
 * select dialog on older hosts. Both paths resolve to the selected row's
 * value, or undefined when the user cancels.
 */
import { SelectList } from "@synthryn/sypi-tui";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent/extension-api";
const MAX_VISIBLE = 12;
const LAYOUT = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 44,
};
const PICKER_HINT = "↑↓ move · enter pick · esc close";
/**
 * Pick one row. The board path mirrors the other extension pickers: an
 * overlay SelectList whose Esc resolves undefined; the dialog path is the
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
      const list = new SelectList(rows, MAX_VISIBLE, theme, LAYOUT);
      if (rows.length > 0)
        list.setSelectedIndex(Math.max(0, Math.min(activeIndex, rows.length - 1)));
      list.onSelect = (item) => done(item.value);
      list.onCancel = () => done(undefined);
      return list;
    },
    frame: {
      title,
      legend: () => [PICKER_HINT],
      cancelValue: () => undefined,
    },
    dialog,
    headless: () => undefined,
  });
  return result.value;
}
