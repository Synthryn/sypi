import { describe, expect, it } from "vitest";
import { alive, folder, mount, PROBE, script } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));
const columnOf = (frame: string, text: string): number =>
  (frame.split("\n").find((line) => line.includes(text)) ?? "").indexOf(text);
const sizeOf = (frame: string): string => [...frame.matchAll(/SIZE=(\d+ \d+)/gu)].at(-1)?.[1] ?? "";

const open = async (settings: Record<string, unknown> = {}) => {
  const bin = folder();
  const t = await mount({ panes: { lazygitCommand: script(bin, "fakegit", PROBE), ...settings } });
  await t.actions.run("panes.lazygit.open");
  await t.settle();
  await eventually(() => expect(sizeOf(t.view.frame())).not.toBe(""));
  return t;
};

describe("pane placement and size", () => {
  it("sits on the right at the width the setting gives, and the program is told that size", async () => {
    const t = await open({ rightColumns: 60 });
    try {
      const frame = t.view.frame();
      expect(sizeOf(frame).endsWith(" 60")).toBe(true);
      expect(columnOf(frame, "MARK-fakegit")).toBeGreaterThan(40);
      expect(rowOf(frame, "TRANSCRIPT")).toBeGreaterThanOrEqual(0);
    } finally {
      await t.view.unmount();
    }
  });

  it("a wider setting gives the program more columns", async () => {
    const narrow = await open({ rightColumns: 50 });
    const narrowSize = sizeOf(narrow.view.frame());
    await narrow.view.unmount();
    const wide = await open({ rightColumns: 70 });
    try {
      expect(Number(sizeOf(wide.view.frame()).split(" ")[1])).toBe(
        Number(narrowSize.split(" ")[1]) + 20,
      );
    } finally {
      await wide.view.unmount();
    }
  });

  it("moves under the conversation at the height the setting gives, live", async () => {
    const t = await open({ placement: "bottom", bottomRows: 12 });
    try {
      const frame = t.view.frame();
      expect(Number(sizeOf(frame).split(" ")[0])).toBe(12);
      expect(rowOf(frame, "MARK-fakegit")).toBeGreaterThan(rowOf(frame, "TRANSCRIPT"));
      t.setPanes({ bottomRows: 8 });
      await t.settle();
      await eventually(() => expect(Number(sizeOf(t.view.frame()).split(" ")[0])).toBe(8));
    } finally {
      await t.view.unmount();
    }
  });

  it("gives way so the conversation keeps its columns", async () => {
    const t = await open({ rightColumns: 400, minMainColumns: 50 });
    try {
      expect(Number(sizeOf(t.view.frame()).split(" ")[1])).toBeLessThanOrEqual(120 - 50);
    } finally {
      await t.view.unmount();
    }
  });

  it("resizes the program when the terminal does", async () => {
    const t = await open({ placement: "bottom", bottomRows: 100 });
    try {
      const before = await eventually(() => {
        const rows = Number(sizeOf(t.view.frame()).split(" ")[0]);
        expect(rows).toBeGreaterThan(10);
        return rows;
      });
      // The program takes every row the window gives up: 40 rows down to 30 is ten fewer.
      await t.view.user.resize(120, 30);
      await t.settle();
      await eventually(() =>
        expect(Number(sizeOf(t.view.frame()).split(" ")[0])).toBe(before - 10),
      );
    } finally {
      await t.view.unmount();
    }
  });
});

describe("pane full screen", () => {
  it("covers the conversation, keeps the program running, and restores", async () => {
    const t = await open();
    try {
      const pid = await t.grandchild();
      expect(t.view.frame()).toContain("TRANSCRIPT");
      await t.actions.run("panes.fullscreen");
      await t.settle();
      expect(t.view.frame()).not.toContain("TRANSCRIPT");
      expect(t.view.frame()).toContain("MARK-fakegit");
      expect(t.view.frame()).toContain("restore");
      await t.actions.run("panes.fullscreen");
      await t.settle();
      expect(t.view.frame()).toContain("TRANSCRIPT");
      expect(alive(pid)).toBe(true);
      expect(t.view.frame()).toContain("MARK-fakegit");
    } finally {
      await t.view.unmount();
    }
  });

  it("can open full screen, and the escape chord brings the composer back", async () => {
    const t = await open({ fullscreen: true, fullscreenLabel: "enlarge", restoreLabel: "shrink" });
    try {
      expect(t.view.frame()).not.toContain("TRANSCRIPT");
      expect(t.view.frame()).toContain("shrink");
      await t.view.user.keyboard("\u001c");
      await eventually(() => expect(t.view.frame()).toContain("TRANSCRIPT"));
      expect(t.view.frame()).toContain("enlarge");
    } finally {
      await t.view.unmount();
    }
  });
});
