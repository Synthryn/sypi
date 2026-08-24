import { describe, expect, it } from "vitest";
import { runInteractionTour } from "../src/tour.ts";

describe("showcase interaction tour", () => {
  it("runs real public pointer, keyboard, resize, and lifecycle routes", async () => {
    const report = await runInteractionTour();

    expect(report.steps).toEqual([
      "start: alternate screen and initial frame",
      "resize: compact 20x16 viewport",
      "pointer: open navigation drawer",
      "keyboard: dismiss navigation drawer",
      "action: open toast",
      "action: close toast",
    ]);
    expect(report.framesWritten).toBeGreaterThanOrEqual(6);
  });
});
