/**
 * A shared row picker for the discovery settings route: one SelectList board
 * over the host's runBoard seam when available, falling back to a plain
 * select dialog on older hosts. Both paths resolve to the selected row's
 * value, or undefined when the user cancels.
 */
import {
  SelectList,
  type Component,
  type SelectItem,
  type SelectListLayoutOptions,
} from "@synthryn/sypi-tui";
import {
  getSelectListTheme,
  type ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";

const MAX_VISIBLE = 12;
const LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 44,
};

const PICKER_HINT = "↑↓/wheel move · enter/click pick · esc close";

/**
 * Pick one row. The board path mirrors the other extension pickers: an
 * overlay SelectList whose Esc resolves undefined; the dialog path is the
 * plain select used by hosts without boards.
 */
export async function pickRow(
  ctx: ExtensionCommandContext,
  rows: SelectItem[],
  title: string,
  activeIndex: number,
): Promise<string | undefined> {
  const dialog = async (): Promise<string | undefined> => {
    const label = await ctx.ui.select(
      title,
      rows.map((row) => row.label),
    );
    return rows.find((row) => row.label === label)?.value;
  };
  if (typeof ctx.ui.runBoard !== "function") return dialog();
  const theme = getSelectListTheme();
  const result = await ctx.ui.runBoard<string | undefined>({
    factory: (_tui, _theme, _keybindings, done) => {
      const list = new SelectList(rows, MAX_VISIBLE, theme, LAYOUT);
      if (rows.length > 0)
        list.setSelectedIndex(Math.max(0, Math.min(activeIndex, rows.length - 1)));
      list.onSelect = (item): void => done(item.value);
      list.onCancel = (): void => done(undefined);
      return list as unknown as Component;
    },
    frame: {
      title,
      legend: () => [PICKER_HINT],
      cancelValue: (): undefined => undefined,
    },
    dialog,
    headless: (): undefined => undefined,
  });
  return result.value;
}
