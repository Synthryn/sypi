import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Button, IconButton } from "../../../../apps/sypi/src/ui/button.tsx";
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

function Page() {
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState(0);
  return (
    <div className="flex flex-col">
      <Button label="First" onPress={() => setHits((n) => n + 1)} />
      <Button label="Opener" onPress={() => setOpen(true)} />
      <span>{`hits:${hits}`}</span>
      {open && (
        <ModalSheet label="Pick" title="Pick one" width={50} onClose={() => setOpen(false)}>
          <span>Body</span>
        </ModalSheet>
      )}
    </div>
  );
}

describe("modal sheet focus", () => {
  it("closing a sheet gives the keys back to the control that opened it, not the first control", async () => {
    const t = await mountKit(<Page />, settings, { columns: 120, rows: 30 });
    try {
      await t.view.user.keyboard("{Tab}{Enter}");
      expect(t.view.frame()).toContain("Pick one");
      await t.view.user.keyboard("{Escape}");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(t.view.frame()).not.toContain("Pick one");
      await t.view.user.keyboard("{Enter}");
      // Enter on the opener opens the sheet again; on the first control it would count a hit.
      expect(t.view.frame()).toContain("Pick one");
      await t.view.user.keyboard("{Escape}");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(t.view.frame()).toContain("hits:0");
    } finally {
      await t.view.unmount();
    }
  });
});

function IconSheetPage() {
  const [open, setOpen] = useState(true);
  return open ? (
    <ModalSheet label="Pick" title="Pick one" width={50} onClose={() => setOpen(false)}>
      <IconButton label="Refresh" icon="refresh" onPress={() => undefined} />
    </ModalSheet>
  ) : (
    <span>closed</span>
  );
}

describe("modal sheet escape", () => {
  it("shows no tooltip over a hovered icon button, and one Escape closes the sheet", async () => {
    const t = await mountKit(<IconSheetPage />, settings, { columns: 120, rows: 30 });
    try {
      await t.view.user.hover(t.view.getByRole("button", { name: "Refresh" }));
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(t.view.frame()).not.toContain("Refresh");
      await t.view.user.keyboard("{Escape}");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(t.view.frame()).toContain("closed");
    } finally {
      await t.view.unmount();
    }
  });
});
