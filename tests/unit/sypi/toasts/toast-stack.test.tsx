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

describe("ToastStack", () => {
  it("caps a burst at four toasts, dropping the oldest", async () => {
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

  it("shows the title and text below the header, and dismisses on press", async () => {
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
