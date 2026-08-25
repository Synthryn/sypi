/**
 * A shared row picker for the discovery settings route: one picker board
 * over the host's runBoard seam when available, falling back to a plain
 * select dialog on older hosts. Both paths resolve to the selected row's
 * value, or undefined when the user cancels.
 */
import type { SelectItem, SelectListLayoutOptions } from "@synthryn/sypi-tui";
import {
  getSelectListTheme,
  Picker,
  type ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";

const MAX_VISIBLE = 12;
const LAYOUT: SelectListLayoutOptions = {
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
      return new Picker<string>({
        items: rows,
        selectedIndex: Math.max(0, Math.min(activeIndex, rows.length - 1)),
        theme,
        layout: LAYOUT,
        maxVisibleRows: MAX_VISIBLE,
        legend: false,
        onSelect: ({ value }): void => done(value),
        onCancel: (): void => done(undefined),
      });
    },
    frame: {
      title,
      size: "medium",
      legend: () => [PICKER_HINT],
      cancelValue: (): undefined => undefined,
    },
    dialog,
    headless: (): undefined => undefined,
  });
  return result.value;
}
