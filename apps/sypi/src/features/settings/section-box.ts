import { useMemo, type RefObject } from "react";
import type { DirectHandle, VirtualFeedHandle } from "@synthryn/sytui";
import type { ScrollingBox } from "../../ui/grant-text.tsx";

/**
 * The settings list as the box a section scrolls in. The feed keeps its own offset to itself and moves
 * by steps, so rows are counted from the section's top, wherever the list has it at that moment.
 */
export function useSectionBox(
  list: RefObject<DirectHandle | null>,
  section: RefObject<DirectHandle | null>,
  feed: RefObject<VirtualFeedHandle | null>,
): RefObject<ScrollingBox | null> {
  return useMemo(() => {
    const offset = (): number =>
      (list.current?.getRect()?.row ?? 0) - (section.current?.getRect()?.row ?? 0);
    return {
      current: {
        // The feed fills the list's box: what it draws lies in it, and nothing else does.
        getRect: () => list.current?.getRect() ?? null,
        getScroll: () => ({
          offset: { row: offset(), column: 0 },
          extent: section.current?.getRect() ?? { width: 0, height: 0 },
        }),
        scrollTo: (row) => feed.current?.scrollBy(row - offset()),
      },
    };
  }, [list, section, feed]);
}
