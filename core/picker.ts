/**
 * jardopi-core/picker — compatibility re-export.
 *
 * `pickValue` and the anchored-list geometry folded onto the first-class board
 * (`tui/board.ts`, T-337). This file stays as a thin wrapper so existing
 * importers of `../../core/picker.ts` keep resolving.
 */
export { BOARD_LAYOUT, BOARD_MAX_VISIBLE, pickValue } from "./tui/board.ts";
