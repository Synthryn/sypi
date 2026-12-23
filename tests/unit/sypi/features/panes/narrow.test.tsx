import { describe, expect, it } from "vitest";
import { folder, mount, PROBE, script } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

const sizeOf = (frame: string): string => [...frame.matchAll(/SIZE=(\d+ \d+)/gu)].at(-1)?.[1] ?? "";
const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

async function open(columns: number, settings: Record<string, Record<string, unknown>> = {}) {
  const bin = folder();
  const t = await mount(
    { panes: { lazygitCommand: script(bin, "fakegit", PROBE), rightColumns: 40 }, ...settings },
    { columns, rows: 40 },
  );
  await t.actions.run("panes.lazygit.open");
  await t.settle();
  await eventually(() => expect(sizeOf(t.view.frame())).not.toBe(""));
  return t;
}

describe("a pane set to sit on the right", () => {
  it("goes under the conversation on a narrow window, where nothing would be left beside it", async () => {
    const t = await open(45);
    try {
      const frame = t.view.frame();
      expect(rowOf(frame, "MARK-fakegit")).toBeGreaterThan(rowOf(frame, "TRANSCRIPT"));
      expect(Number(sizeOf(frame).split(" ")[1])).toBeGreaterThanOrEqual(40);
    } finally {
      await t.view.unmount();
    }
  });

  it("stays beside it on a wide window, and moves with the narrow width setting", async () => {
    const wide = await open(140);
    try {
      expect(rowOf(wide.view.frame(), "MARK-fakegit")).toBeLessThanOrEqual(
        rowOf(wide.view.frame(), "TRANSCRIPT") + 3,
      );
    } finally {
      await wide.view.unmount();
    }
    const raised = await open(140, { responsive: { narrowColumns: 150 } });
    try {
      expect(rowOf(raised.view.frame(), "MARK-fakegit")).toBeGreaterThan(
        rowOf(raised.view.frame(), "TRANSCRIPT"),
      );
    } finally {
      await raised.view.unmount();
    }
  });
});
