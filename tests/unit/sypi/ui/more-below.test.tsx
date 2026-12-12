import type { DirectLayoutEvent } from "sytui";
import { describe, expect, it } from "vitest";
import { MoreBelow, useMoreBelow } from "../../../../apps/sypi/src/ui/more-below.tsx";
import { mountKit } from "./testing.tsx";

/**
 * A panel of at most six rows scrolling `count` rows, with the cue under it as every consumer places
 * it. `heights` collects the scroller's height from every layout the renderer commits.
 */
function Panel({ count, heights = [] }: { readonly count: number; readonly heights?: number[] }) {
  const more = useMoreBelow();
  const onLayoutChange = (event: DirectLayoutEvent): void => {
    heights.push(event.contentRect.height);
    more.track.onLayoutChange(event);
  };
  return (
    <div className="flex flex-col max-h-[6rem]">
      <div
        {...more.track}
        onLayoutChange={onLayoutChange}
        className="flex flex-col shrink min-h-0 overflow-y-auto"
      >
        {Array.from({ length: count }, (_, index) => (
          <span key={index}>{`row-${index}`}</span>
        ))}
      </div>
      <MoreBelow below={more.below} scroller={more.scroller} />
    </div>
  );
}

/** The 0-based screen row of each `row-N` line. */
const rowsOf = (frame: string): Map<string, number> =>
  new Map(
    frame.split("\n").flatMap((line, at) => {
      const name = /row-\d+/u.exec(line)?.[0];
      return name === undefined ? [] : [[name, at] as const];
    }),
  );

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe("MoreBelow", () => {
  it("an overflowing panel keeps the height of its first layout when the cue arrives", async () => {
    const heights: number[] = [];
    const { view } = await mountKit(<Panel count={20} heights={heights} />);
    await settle();
    const frame = view.frame();
    expect(frame).toContain("More below");
    // The cue's row is held from the first layout, so the scroller never shrinks under the pointer
    // when the words arrive: every committed layout has the five rows the cue leaves it.
    expect(heights).not.toHaveLength(0);
    expect(new Set(heights)).toEqual(new Set([5]));
    expect(rowsOf(frame).get("row-4")).toBe(4);
    expect(rowsOf(frame).has("row-5")).toBe(false);
  });

  it("a panel that fits gives the reserved row back, leaving no blank gap", async () => {
    const { view } = await mountKit(
      <div className="flex flex-col">
        <Panel count={2} />
        <span>after</span>
      </div>,
    );
    await settle();
    const frame = view.frame();
    expect(frame).not.toContain("More below");
    // The panel is its two rows tall, as before a row was reserved: "after" follows directly.
    expect(frame.split("\n").indexOf("after")).toBe(2);
  });
});
