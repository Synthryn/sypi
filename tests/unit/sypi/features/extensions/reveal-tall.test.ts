import { expect, it } from "vitest";
import { revealOffset } from "../../../../../apps/sypi/src/features/extensions/reveal.ts";

const FRAME = { row: 20, height: 2 };

/** Every offset a list goes through while each scroll asks again, as a list that lays out anew does. */
function followed(top: number, height: number, start: number): number[] {
  const seen = [start];
  for (let turn = 0; turn < 10; turn++) {
    const offset = seen.at(-1) ?? 0;
    const next = revealOffset(FRAME, { row: FRAME.row + top - offset, height }, offset);
    if (next === undefined) return seen;
    seen.push(next);
  }
  throw new Error(`still scrolling: ${seen.join(", ")}`);
}

it("comes to rest on a choice taller than the list, with its first row on top", () => {
  expect(followed(6, 3, 0)).toEqual([0, 6]);
  expect(followed(6, 3, 12)).toEqual([12, 6]);
  expect(followed(0, 3, 0)).toEqual([0]);
});

it("leaves a list alone while a taller choice fills it", () => {
  expect(followed(6, 5, 8)).toEqual([8]);
});
