/**
 * jardopi-core/picker — the Convention-A anchored picker (the T-330 UI kit).
 *
 * A bare `SelectList` mounted in place of the editor via
 * `ctx.ui.custom(factory, { overlay: false })` and wrapped in
 * `boardWithSeparator`, resolving the chosen item's value (Esc → undefined).
 * Promoted from jardopi-tasks' `pickValue`: every closed-set pick (edit field,
 * priority, status, …) goes through this, so no board flow ever asks free text
 * for an enumerable answer. `BOARD_MAX_VISIBLE` / `BOARD_LAYOUT` are the
 * standard row budget and column layout shared by every anchored board and
 * picker.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type { SelectItem, SelectListLayoutOptions, SelectListTheme } from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import { boardWithSeparator } from "./board.ts";

/** Standard row budget — an anchored board/picker shows at most this many rows. */
export const BOARD_MAX_VISIBLE = 12;

/** Standard column layout for anchored boards and pickers. */
export const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 48,
};

/**
 * A Convention-A anchored submenu: a bare `SelectList` of `items` mounted in
 * place of the editor, resolving the chosen value (Esc → undefined).
 * `listTheme` defaults to the live theme (`getSelectListTheme()`); tests pass
 * an identity theme so the list builds without an initialized theme.
 */
export async function pickValue(
  ctx: Pick<ExtensionContext, "ui">,
  items: SelectItem[],
  listTheme?: SelectListTheme,
): Promise<string | undefined> {
  return ctx.ui.custom<string | undefined>(
    (_tui, _theme, _keybindings, done) => {
      const list = new SelectList(
        items,
        BOARD_MAX_VISIBLE,
        listTheme ?? getSelectListTheme(),
        BOARD_LAYOUT,
      );
      list.onSelect = (item): void => done(item.value);
      list.onCancel = (): void => done(undefined);
      return boardWithSeparator(list);
    },
    { overlay: false },
  );
}
