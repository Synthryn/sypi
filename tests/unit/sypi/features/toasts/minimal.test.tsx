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
  const m = await mountFeature(toastsFeature, ["toasts"], {
    settings: { ui: { mode }, progress: { reduceMotion: true } },
    columns: 80,
    rows: 20,
  });
  unmount = () => m.view.unmount();
  showToast(m.app, { tone: "success", text: "Copied to the clipboard" });
  await m.settle();
  return m;
}

describe("toasts in the minimal interface", () => {
  it("is one plain line along the bottom edge, not a card", async () => {
    const m = await toasted("minimal");
    const rows = m.view.frame().split("\n");
    const at = rows.findIndex((line) => line.includes("Copied to the clipboard"));
    expect(at).toBeGreaterThan(14);
    expect(rows[at]).not.toMatch(/[│┃╭╮]/u);
    expect(rows.filter((line) => line.trim() !== "")).toHaveLength(1);
  });

  it("Full still floats a card top right", async () => {
    const m = await toasted("full");
    const rows = m.view.frame().split("\n");
    expect(rows.findIndex((line) => line.includes("Copied to the clipboard"))).toBeLessThan(6);
  });
});
