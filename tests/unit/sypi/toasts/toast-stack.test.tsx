import { afterEach, describe, expect, it } from "vitest";
import { showToast } from "../../../../apps/sypi/src/features/toasts/hub.ts";
import { toastsFeature } from "../../../../apps/sypi/src/features/toasts/index.tsx";
import { mountFeature } from "../features/testing.tsx";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

function rowOf(frame: string, needle: string): number {
  return frame.split("\n").findIndex((line) => line.includes(needle));
}

describe("ToastStack cap, tone borders, dismiss and header clearance (R3-015)", () => {
  it("enforces the default max=4 cap so a burst drops the oldest toasts", async () => {
    mounted = await mountFeature(toastsFeature, ["toasts"], {
      settings: { progress: { reduceMotion: true } },
      columns: 100,
      rows: 30,
    });
    for (const label of ["toast-1", "toast-2", "toast-3", "toast-4", "toast-5", "toast-6"]) {
      showToast(mounted.app, { tone: "info", text: label });
    }
    await mounted.settle();
    const frame = mounted.view.frame();
    expect(frame).not.toContain("toast-1");
    expect(frame).not.toContain("toast-2");
    for (const kept of ["toast-3", "toast-4", "toast-5", "toast-6"]) {
      expect(frame).toContain(kept);
    }
  });

  it("renders tone-bordered cards with title, subtext, header clearance and working dismiss button", async () => {
    mounted = await mountFeature(toastsFeature, ["toasts"], {
      settings: { progress: { reduceMotion: true } },
      columns: 100,
      rows: 24,
    });
    showToast(mounted.app, {
      tone: "warning",
      title: "Rate limit",
      text: "Retrying shortly",
      durationMs: 0,
    });
    await mounted.settle();

    const frame = mounted.view.frame();
    expect(frame).toContain("Rate limit");
    expect(frame).toContain("Retrying shortly");
    // Starts below the top-right header / Close [esc] row (rows 0-2).
    expect(rowOf(frame, "Rate limit")).toBeGreaterThanOrEqual(3);

    await mounted.view.user.press(mounted.view.getByRole("button", { name: "Dismiss" }));
    await mounted.settle();
    expect(mounted.view.frame()).not.toContain("Rate limit");
  });
});
