import { describe, expect, it, vi } from "vitest";
import { UserAttentionTracker } from "../src/core/user-attention.ts";

describe("UserAttentionTracker", () => {
  it("restores the previous nested claim when the latest one ends", () => {
    const tracker = new UserAttentionTracker();
    const states: Array<{ active: boolean; message?: string }> = [];
    tracker.subscribe((state) => states.push(state));

    const endSelection = tracker.begin("sypi: waiting for selection");
    const endInput = tracker.begin("sypi: waiting for input");
    endInput();
    endInput();
    endSelection();

    expect(states).toEqual([
      { active: false },
      { active: true, message: "sypi: waiting for selection" },
      { active: true, message: "sypi: waiting for input" },
      { active: true, message: "sypi: waiting for selection" },
      { active: false },
    ]);
  });

  it("releases attention when an interactive operation rejects", async () => {
    const tracker = new UserAttentionTracker();
    const listener = vi.fn<(state: { active: boolean; message?: string }) => void>();
    tracker.subscribe(listener);

    await expect(
      tracker.during("sypi: waiting for input", async () => {
        throw new Error("cancelled");
      }),
    ).rejects.toThrow("cancelled");

    expect(tracker.state).toEqual({ active: false });
    expect(listener).toHaveBeenLastCalledWith({ active: false });
  });
});
