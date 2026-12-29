import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { DirectHandle, VirtualFeedHandle } from "@synthryn/sytui";

/**
 * Keeps the selected setting in view: once per move, and again when its own field or error line grows it.
 * Anything else, a resize, a remount or a list change above the row, leaves the list where the user scrolled it.
 */
export function useReveal({
  tab,
  move,
  form,
  busy,
  atTop,
  indexOf,
}: {
  readonly tab: string;
  /** Changes when the user moves the selection: tab, query and selected id. */
  readonly move: string;
  /** The row's own content: its field and its error line. */
  readonly form: string;
  /** A choice menu or a row's field is open. */
  readonly busy: boolean;
  /** The tab's first setting is the selected one. */
  readonly atTop: boolean;
  /** The feed index of the selected row, for one that is not mounted. */
  readonly indexOf: () => number;
}): {
  readonly body: RefObject<DirectHandle | null>;
  readonly feed: RefObject<VirtualFeedHandle | null>;
  readonly row: RefObject<DirectHandle | null>;
  readonly onPlaced: () => void;
} {
  /** The list's box, for the room the selected row must fit in. */
  const body = useRef<DirectHandle>(null);
  const feed = useRef<VirtualFeedHandle>(null);
  const row = useRef<DirectHandle>(null);
  const pending = useRef(false);
  const asked = useRef("");
  const shownTab = useRef(tab);
  const armedBy = useRef("");
  useEffect(() => {
    // atTop flipping on its own (the list changed above the row) is not a request to see it.
    if (armedBy.current === `${move}|${form}`) return;
    const opening = armedBy.current === "";
    armedBy.current = `${move}|${form}`;
    // The page and a tab open at the top: the first setting may sit below a long panel or be taller
    // than the room left, and must not pull the list down.
    pending.current = (shownTab.current === tab && !opening) || !atTop;
    shownTab.current = tab;
  }, [move, form, tab, atTop]);
  const reveal = (): void => {
    const box = body.current?.getRect();
    if (!pending.current || !box) return;
    const rect = row.current?.getRect();
    if (!rect) {
      const at = indexOf();
      if (at >= 0 && asked.current !== move) {
        asked.current = move;
        feed.current?.scrollToIndex(at, "start");
      }
      return;
    }
    const top = rect.row - box.row;
    const overflow = rect.row + rect.height - (box.row + box.height);
    const delta = top < 0 || rect.height > box.height ? top : Math.max(0, overflow);
    // Done only once the row is in place: a rect read while an earlier scroll is still landing is stale, and the next layout checks again.
    if (delta === 0) pending.current = false;
    else row.current?.scrollIntoView({ block: rect.height > box.height ? "start" : "nearest" });
  };
  const now = useRef({ reveal, move, form, indexOf });
  now.current = { reveal, move, form, indexOf };
  // The effect that asked read the rect before a new field or error line was laid out, so that growth
  // asks again. A reflow (a resize, a remount laid out at height 0 first) grows the row with its form unchanged.
  const placed = useRef({ move: "", form: "", height: 0 });
  const onPlaced = useCallback(() => {
    const height = row.current?.getRect()?.height ?? 0;
    const { move: key, form: shown } = now.current;
    const last = placed.current;
    // A position change alone keeps the baseline, so growth that lands a layout after its form change still counts.
    if (last.move !== key || last.height !== height) {
      if (last.move === key && height > last.height && last.form !== shown) pending.current = true;
      placed.current = { move: key, form: shown, height };
    }
    now.current.reveal();
  }, []);
  useEffect(reveal);
  const rearm = useCallback(() => {
    pending.current = true;
    // The feed's own scroll is the truth: the row's handle can still answer with the rect it had before the list scrolled away.
    const at = now.current.indexOf();
    if (at >= 0) feed.current?.scrollToIndex(at, "nearest");
    now.current.reveal();
  }, []);
  // A closed menu or field hands the focus back to the search field and the host scrolls the list to it, away from the row.
  // That lands after this commit, and the row's handle can still answer with its old rect: ask the feed again.
  const wasBusy = useRef(false);
  useEffect(() => {
    const closed = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (!closed) return;
    const timer = setTimeout(rearm, 0);
    return () => clearTimeout(timer);
  }, [busy, rearm]);
  return { body, feed, row, onPlaced };
}
