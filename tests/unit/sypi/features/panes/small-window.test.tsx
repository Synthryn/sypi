import { describe, expect, it } from "vitest";
import { folder, mount, PROBE, script } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

const open = async (columns: number, rows: number) => {
  const bin = folder();
  const program = script(bin, "fakegit", PROBE);
  const t = await mount(
    { panes: { lazygitCommand: program, nvimCommand: program } },
    { columns, rows },
  );
  await t.actions.run("panes.lazygit.open");
  await t.settle();
  return t;
};

describe("panes in a small window", () => {
  it.each([
    [59, 24],
    [40, 20],
  ])("opens full screen at %ix%i, where no program row would fit", async (columns, rows) => {
    const t = await open(columns, rows);
    try {
      await eventually(() => expect(t.view.frame()).toContain("SIZE="));
      expect(t.app.get().paneFullscreen).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });

  it("counts the other tabs and keeps the full-screen button at 60x16", async () => {
    const t = await open(60, 16);
    try {
      await t.actions.run("panes.nvim.open");
      await t.settle();
      // The count is on the one tab; the full-screen mark and the close button are still on the strip.
      await eventually(() => expect(t.view.frame()).toMatch(/nvim \+1.*✕.*▣/u));
    } finally {
      await t.view.unmount();
    }
  });
});
