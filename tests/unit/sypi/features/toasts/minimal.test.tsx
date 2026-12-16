import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import { showToast } from "../../../../../apps/sypi/src/features/toasts/hub.ts";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function toasted(mode: "full" | "minimal") {
  const m = await mountFeature(toastsFeature, ["toasts", "dock"], {
    settings: { ui: { mode }, progress: { reduceMotion: true } },
    columns: 80,
    rows: 20,
    inline: mode === "minimal",
    before: ({ slots }) => {
      slots.declare("dock", () => createElement("span", null, "› Message SyPi"));
    },
  });
  unmount = () => m.view.unmount();
  showToast(m.app, { tone: "success", text: "Job finished: npm run lint" });
  await m.settle();
  return m;
}

describe("toasts in the minimal interface", () => {
  it("is a box above the composer that leaves the composer row whole", async () => {
    const m = await toasted("minimal");
    const rows = m.view.frame().split("\n");
    const at = rows.findIndex((line) => line.includes("Job finished: npm run lint"));
    const composer = rows.findIndex((line) => line.includes("› Message SyPi"));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(composer).toBeGreaterThan(at);
    expect(rows[composer]?.trim()).toBe("› Message SyPi");
    expect(rows[at]).not.toContain("Message");
    expect(rows[at]?.trimEnd().endsWith("lint")).toBe(true);
  });

  it("Full still floats a card top right", async () => {
    const m = await toasted("full");
    const rows = m.view.frame().split("\n");
    expect(rows.findIndex((line) => line.includes("Copied to the clipboard"))).toBeLessThan(6);
  });
});
