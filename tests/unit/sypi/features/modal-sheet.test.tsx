import { useState } from "react";
import { TextArea } from "sytui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button, IconButton } from "../../../../apps/sypi/src/ui/button.tsx";
import { ListRow } from "../../../../apps/sypi/src/ui/list.tsx";
import { TextBox } from "../../../../apps/sypi/src/ui/text-box.tsx";
import { mountKit } from "../ui/testing.tsx";
import { ModalSheet, standardModal } from "../../../../apps/sypi/src/features/modal-sheet.tsx";
import { COMPOSER_FIELD_ID } from "../../../../apps/sypi/src/ui/modals-open.ts";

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

/** A draft box that opens a sheet on Enter, as the composer opens one; the sheet can hand over to a second. */
function DraftPage() {
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState<"first" | "second" | null>(null);
  const [hits, setHits] = useState(0);
  return (
    <div className="flex flex-col">
      <TextBox
        label="Draft"
        value={draft}
        onChange={setDraft}
        onSubmit={() => setOpen("first")}
        autoFocus
      />
      <span>{`draft:${draft} hits:${hits}`}</span>
      {open === "first" && (
        <ModalSheet label="First" title="First sheet" width={50} onClose={() => setOpen(null)}>
          <Button label="Next" onPress={() => setOpen("second")} />
        </ModalSheet>
      )}
      {open === "second" && (
        <ModalSheet label="Second" title="Second sheet" width={50} onClose={() => setOpen(null)}>
          <Button label="Count" onPress={() => setHits((n) => n + 1)} />
        </ModalSheet>
      )}
    </div>
  );
}

/** A composer that never had focus, under a sheet already open (as Ctrl+K opens the palette with nothing focused). */
function ComposerPage() {
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(true);
  return (
    <div className="flex flex-col">
      <Button label="Earlier" onPress={() => undefined} />
      <TextArea id={COMPOSER_FIELD_ID} aria-label="Composer" value={draft} onChange={setDraft} />
      <span>{`draft:${draft}`}</span>
      {open && (
        <ModalSheet label="Palette" title="Palette sheet" width={50} onClose={() => setOpen(false)}>
          <Button label="Run" onPress={() => undefined} />
        </ModalSheet>
      )}
    </div>
  );
}

describe("modal sheet focus hand-back", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("text typed straight after closing a sheet opened with nothing focused lands in the composer", async () => {
    const t = await mountKit(<ComposerPage />, settings, { columns: 120, rows: 30 });
    try {
      expect(t.view.frame()).toContain("Palette sheet");
      // No timer runs between the close and the typing, as when keys arrive under load: they must
      // not fall into a gap with nothing focused.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await t.view.user.keyboard("{Escape}hello");
      expect(t.view.frame()).not.toContain("Palette sheet");
      expect(t.view.frame()).toContain("draft:hello");
    } finally {
      await t.view.unmount();
    }
  });

  it("a sheet that replaces another keeps the keys, and closing it still returns them to the box", async () => {
    const t = await mountKit(<DraftPage />, settings, { columns: 120, rows: 30 });
    try {
      await t.view.user.keyboard("{Enter}");
      await t.view.user.keyboard("{Enter}");
      expect(t.view.frame()).toContain("Second sheet");
      await new Promise((resolve) => setTimeout(resolve, 50));
      // The keys stayed in the second sheet, not the draft behind it: Enter counts there.
      await t.view.user.keyboard("{Enter}");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await t.view.user.keyboard("{Escape}hi");
      expect(t.view.frame()).toContain("draft:hi hits:1");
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

/** A filtering dialog: the button narrows its list from eight rows to one, as typing in a search does. */
function FilterSheet() {
  const [count, setCount] = useState(8);
  return (
    <ModalSheet
      label="Filter"
      title="Filter list"
      width={50}
      onClose={() => undefined}
      footer={<Button variant="primary" label="Done" onPress={() => undefined} />}
    >
      <Button label="Narrow" onPress={() => setCount(1)} />
      {Array.from({ length: count }, (_, at) => (
        <span key={at}>{`item ${at}`}</span>
      ))}
    </ModalSheet>
  );
}

describe("modal sheet size", () => {
  it("keeps its size while its content narrows", async () => {
    const t = await mountKit(<FilterSheet />, settings, { columns: 120, rows: 30 });
    try {
      const before = extent(t.view.frame(), ["Filter list", "Done", "item 7"]).rows;
      expect(before[2]).toBeGreaterThan(0);
      // The dialog opens with its first control, the button, focused.
      await t.view.user.keyboard("{Enter}");
      const frame = t.view.frame();
      expect(frame).not.toContain("item 7");
      expect(extent(frame, ["Filter list", "Done"]).rows).toEqual(before.slice(0, 2));
    } finally {
      await t.view.unmount();
    }
  });
});

/** A list steered from outside its rows, as a search box steers one: the button highlights the last row. */
function SteeredSheet() {
  const [at, setAt] = useState(0);
  return (
    <ModalSheet label="Steer" title="Steer list" width={50} onClose={() => undefined}>
      <Button label="Last" onPress={() => setAt(29)} />
      {Array.from({ length: 30 }, (_, row) => (
        <ListRow
          key={row}
          title={`row ${row}`}
          selected={row === at}
          tabStop={false}
          onPress={() => undefined}
        />
      ))}
    </ModalSheet>
  );
}

describe("modal sheet list", () => {
  it("scrolls the highlighted row into view", async () => {
    const t = await mountKit(<SteeredSheet />, settings, { columns: 120, rows: 20 });
    try {
      expect(t.view.frame()).not.toContain("row 29");
      await t.view.user.keyboard("{Enter}");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(t.view.frame()).toContain("row 29");
    } finally {
      await t.view.unmount();
    }
  });
});
