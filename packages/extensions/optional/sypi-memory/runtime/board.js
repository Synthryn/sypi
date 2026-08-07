/**
 * sypi-memory/board — the `/memory` board.
 *
 * `/memory` and `/memory <query>` render a `SelectList`-backed board: rows are
 * the recent (or search-ranked) notes, Enter resolves "view" for the hovered
 * row's full text, and `f` resolves "forget" for it directly, no retyping the
 * id into a second call.
 */
import { SelectList } from "@synthryn/sypi-tui";
import { clampLines } from "@synthryn/sypi-coding-agent/extension-api";
const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 48,
};
/** One-line key hint shown under the rows. */
export const BOARD_HINT = "enter view · f forget · q/esc close";
/** Longest label shown per row before truncation. */
const MAX_LABEL = 60;
/** Flatten whitespace and cap length so a row's label stays one readable line. */
function collapse(text) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_LABEL ? `${flat.slice(0, MAX_LABEL - 1)}…` : flat;
}
/** Board rows from `opList`/`opSearch` output: label = the note, description = score or id. */
export function buildMemoryBoardRows(rows) {
  return rows.map((row) => ({
    value: row.id,
    label: collapse(row.text),
    description: row.score !== undefined ? `score ${row.score.toFixed(2)}` : row.id,
  }));
}
/**
 * `framed` (centered-overlay boards): the frame draws the key legend on its
 * own bottom rule, so the inner board must not repeat `BOARD_HINT`. Anchored
 * mounts leave it `false` and keep the inline hint.
 */
export function createMemoryBoard(items, listTheme, done, framed = false) {
  const list = new SelectList(items, BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
  list.onSelect = (item) => {
    done({ kind: "view", id: item.value });
  };
  list.onCancel = () => {
    done(undefined);
  };
  return {
    render(width) {
      const lines = framed ? [...list.render(width)] : [...list.render(width), BOARD_HINT];
      return clampLines(lines, width);
    },
    handleInput(data) {
      if (data === "f") {
        const item = list.getSelectedItem();
        if (item !== null) done({ kind: "forget", id: item.value });
        return;
      }
      list.handleInput(data);
    },
    invalidate() {
      list.invalidate();
    },
  };
}
