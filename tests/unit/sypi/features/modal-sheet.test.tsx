import { describe, expect, it } from "vitest";
import { Button } from "../../../../apps/sypi/src/ui/button.tsx";
import { mountKit } from "../ui/testing.tsx";
import { ModalSheet, standardModal } from "../../../../apps/sypi/src/features/modal-sheet.tsx";

const sheet = (
  <ModalSheet
    label="Pick"
    title="Pick one"
    width={50}
    onClose={() => undefined}
    footer={<Button variant="primary" label="Done" onPress={() => undefined} />}
  >
    <span>Body</span>
  </ModalSheet>
);

const settings = { progress: { reduceMotion: true } };

/** Rows of `frame` that hold a piece of the dialog, and the widest column any of them reaches. */
const extent = (frame: string, texts: readonly string[]) => {
  const lines = frame.split("\n");
  const rows = texts.map((text) => lines.findIndex((line) => line.includes(text)));
  const right = Math.max(...lines.map((line) => line.trimEnd().length));
  return { rows, right };
};

describe("modal sheet", () => {
  it("fills the screen on a phone: title bar on top, actions at the bottom, close at the right", async () => {
    const t = await mountKit(sheet, settings, { columns: 45, rows: 30 });
    try {
      const { rows, right } = extent(t.view.frame(), ["Pick one", "Body", "Done"]);
      expect(rows.every((row) => row >= 0)).toBe(true);
      expect(rows[0]).toBeLessThanOrEqual(2);
      expect(rows[2]).toBeGreaterThanOrEqual(30 - 4);
      expect(right).toBeGreaterThanOrEqual(40);
    } finally {
      await t.view.unmount();
    }
  });

  it("is a centred card on a desktop window", async () => {
    const t = await mountKit(sheet, settings, { columns: 120, rows: 30 });
    try {
      const { rows, right } = extent(t.view.frame(), ["Pick one", "Done"]);
      expect(rows[0]).toBeGreaterThan(4);
      expect(rows[1]).toBeLessThan(30 - 4);
      expect(right).toBeLessThan(100);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("modal sheet scrim", () => {
  it("hides what is behind the sheet, so no text shows through beside the card", async () => {
    const behind = (
      <>
        <span>behind-the-sheet</span>
        {sheet}
      </>
    );
    const t = await mountKit(behind, settings, { columns: 120, rows: 30 });
    try {
      expect(t.view.frame()).toContain("Pick one");
      expect(t.view.frame()).not.toContain("behind-the-sheet");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("standard modal widths", () => {
  const modal = { sm: "56ch", md: "72ch", lg: "90ch", xl: "120ch", full: "100%" };
  it("a dialog gets the smallest of sm, md, lg and xl that holds what it asked for", () => {
    expect([50, 56, 60, 72, 80, 90, 100, 120].map((w) => standardModal(w, modal))).toEqual([
      "w-modal-sm",
      "w-modal-sm",
      "w-modal-md",
      "w-modal-md",
      "w-modal-lg",
      "w-modal-lg",
      "w-modal-xl",
      "w-modal-xl",
    ]);
  });
  it("keeps a wider ask than xl as it is", () => {
    expect(standardModal(140, modal)).toBeUndefined();
  });
});
