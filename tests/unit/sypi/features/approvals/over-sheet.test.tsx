import { describe, expect, it } from "vitest";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import { mount } from "./harness.tsx";

const sheet = (closed: { count: number }) => (
  <ModalSheet label="Servers" title="Servers" width={60} onClose={() => void closed.count++}>
    <span>sheet-body</span>
  </ModalSheet>
);

describe("approval over an open sheet", () => {
  it("shows the card above the sheet and answers it by pointer while the sheet stays open", async () => {
    const closed = { count: 0 };
    const t = await mount({}, 30, 100, sheet(closed));
    try {
      await t.ask("a1");
      expect(t.view.frame()).toContain("Permission needed");
      expect(t.view.frame()).toContain("sheet-body");
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));

      expect(t.control.answers).toEqual([["a1", "once"]]);
      await t.resolve("a1");
      expect(t.view.frame()).not.toContain("Permission needed");
      expect(t.view.frame()).toContain("sheet-body");
      expect(closed.count).toBe(0);
    } finally {
      await t.view.unmount();
    }
  });

  it("answers by its key while the sheet is open", async () => {
    const closed = { count: 0 };
    const t = await mount({}, 30, 100, sheet(closed));
    try {
      await t.ask("a1");
      await t.view.user.keyboard("{Alt>}o{/Alt}");
      expect(t.control.answers).toEqual([["a1", "once"]]);
      expect(closed.count).toBe(0);
    } finally {
      await t.view.unmount();
    }
  });
});
