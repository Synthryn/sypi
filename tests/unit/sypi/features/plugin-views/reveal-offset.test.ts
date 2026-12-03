import { describe, expect, it } from "vitest";
import { panelRevealOffset } from "../../../../../apps/sypi/src/features/plugin-views/scroll-box.tsx";

// A panel 10 rows tall starting at screen row 20.
const frame = { row: 20, height: 10 };

describe("panel reveal", () => {
  it("leaves a control that is fully visible where it is, even one that would fit from the top", () => {
    expect(panelRevealOffset(frame, { row: 24, height: 1 }, 12)).toBeUndefined();
    expect(panelRevealOffset(frame, { row: 29, height: 1 }, 12)).toBeUndefined();
  });

  it("scrolls to the very top for a control near the top that is out of view", () => {
    // Row 18 is above the frame; at offset 1 its place in the content is row 1 < 10.
    expect(panelRevealOffset(frame, { row: 18, height: 1 }, 1)).toBe(0);
  });

  it("scrolls just far enough for a control deeper in the content", () => {
    expect(panelRevealOffset(frame, { row: 31, height: 1 }, 30)).toBe(32);
    expect(panelRevealOffset(frame, { row: 18, height: 1 }, 30)).toBe(28);
  });
});
