import { describe, expect, it } from "vitest";
import { type Mounted, openPage, portable, press } from "./editor-kit.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

const SPINNER = "\u25DC";
const PHONE = { columns: 45, rows: 60 } as const;

type ExportReply = Awaited<ReturnType<ReturnType<typeof testAdmin>["transfer"]["exportPreview"]>>;
const MAIN = {
  exports: { main: { document: portable("Be brief."), warnings: [], omittedPrivateFields: [] } },
};

/** Profile opens and export previews that wait until the test answers them, one gate per call. */
function heldAdmin(exports: Parameters<typeof testAdmin>[0] = {}) {
  const base = testAdmin(exports);
  const opens: { id: string; answer: () => void }[] = [];
  /** Answers one export read: with the fake's own reply, or with `reply` (a transport failure). */
  const reads: ((reply?: ExportReply) => void)[] = [];
  const scans: (() => void)[] = [];
  const imports: (() => void)[] = [];
  let holdOpens = false;
  const admin = {
    ...base,
    editor: {
      ...base.editor,
      open: async (id: string) => {
        if (holdOpens) await new Promise<void>((answer) => opens.push({ id, answer }));
        return base.editor.open(id);
      },
    },
    transfer: {
      ...base.transfer,
      exportPreview: async (id: string) => {
        const reply = await new Promise<ExportReply | undefined>((answer) => reads.push(answer));
        return reply ?? base.transfer.exportPreview(id);
      },
      scanSources: async (folder?: string) => {
        await new Promise<void>((answer) => scans.push(answer));
        return base.transfer.scanSources(folder);
      },
      previewImport: async (path: string) => {
        await new Promise<void>((answer) => imports.push(answer));
        return base.transfer.previewImport(path);
      },
    },
  } as typeof base;
  return { admin, opens, reads, scans, imports, hold: () => (holdOpens = true) };
}
/** The frame line holding the export button's label: its glyph shows whether the read is pending. */
const exportLine = (m: Mounted): string =>
  m
    .frame()
    .split("\n")
    .find((line) => line.includes("Portable export preview")) ?? "";

describe("export preview on a phone", () => {
  it("a refusal stays on screen when the editor's open answers after it, and the button stops spinning", async () => {
    const held = heldAdmin();
    held.hold();
    const m = await mountProfiles(held.admin, PHONE);
    await m.actions.run("profile.pick");
    await eventually(async () => {
      await m.settle();
      expect(held.opens).toHaveLength(1);
    });
    await press(m, /Portable export preview/u, () => expect(exportLine(m)).toContain(SPINNER));
    held.reads[0]?.();
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("profile main not found");
    });
    expect(exportLine(m)).not.toContain(SPINNER);
    held.opens[0]?.answer();
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("Be brief.");
    });
    expect(m.frame()).toContain("profile main not found");
  });

  it("a pending export shows on its button until the preview opens, and Escape stops it at once", async () => {
    const held = heldAdmin(MAIN);
    const m = await mountProfiles(held.admin, PHONE);
    await openPage(m);
    expect(exportLine(m)).not.toContain(SPINNER);
    await press(m, /Portable export preview/u, () => expect(exportLine(m)).toContain(SPINNER));
    held.reads[0]?.();
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("Review export document");
    });
    await m.keys("{Escape}");
    expect(m.frame()).not.toContain("Review export document");
    expect(exportLine(m)).not.toContain(SPINNER);
    await press(m, /Portable export preview/u, () => expect(exportLine(m)).toContain(SPINNER));
    await m.keys("{Escape}");
    expect(exportLine(m)).not.toContain(SPINNER);
    held.reads[1]?.();
    await m.settle();
    expect(m.frame()).not.toContain("Review export document");
    expect(exportLine(m)).not.toContain(SPINNER);
    // Another sheet's read is not the export's: its button stays still while that one loads.
    await m.view.user.press(m.view.getByRole("button", { name: /Find other tools/u }));
    await m.keys("{Enter}");
    await eventually(() => expect(held.scans).toHaveLength(1));
    expect(exportLine(m)).not.toContain(SPINNER);
    held.scans[0]?.();
  });

  it.each([
    ["an import preview", "Import file", "/nowhere/profile.json", "imports"],
    ["a source scan", "Find other tools", "", "scans"],
  ] as const)(
    "%s started over a pending export takes over the busy state",
    async (_, label, typed, gate) => {
      const held = heldAdmin(MAIN);
      const m = await mountProfiles(held.admin, PHONE);
      await openPage(m);
      await press(m, /Portable export preview/u, () => expect(exportLine(m)).toContain(SPINNER));
      await m.view.user.press(m.view.getByRole("button", { name: new RegExp(label, "u") }));
      await m.keys(`${typed}{Enter}`);
      await eventually(() => expect(held[gate]).toHaveLength(1));
      await m.settle();
      expect(exportLine(m)).not.toContain(SPINNER);
      held.reads[0]?.();
      held[gate][0]?.();
      await m.settle();
      expect(m.frame()).not.toContain("Review export document");
      expect(exportLine(m)).not.toContain(SPINNER);
    },
  );

  it("a second export takes over the pending state: the first reply leaves the button spinning", async () => {
    const held = heldAdmin(MAIN);
    const m = await mountProfiles(held.admin, PHONE);
    await openPage(m);
    await press(m, /Portable export preview/u, () => expect(held.reads).toHaveLength(1));
    // The pending button takes no press; the page's `e` key starts the export again.
    await m.keys("e");
    await eventually(() => expect(held.reads).toHaveLength(2));
    held.reads[0]?.();
    await m.settle();
    expect(m.frame()).not.toContain("Review export document");
    expect(exportLine(m)).toContain(SPINNER);
    held.reads[1]?.();
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("Review export document");
    });
    expect(exportLine(m)).not.toContain(SPINNER);
  });

  it("a transport failure stops the spinner and says what went wrong", async () => {
    const held = heldAdmin(MAIN);
    const m = await mountProfiles(held.admin, PHONE);
    await openPage(m);
    await press(m, /Portable export preview/u, () => expect(exportLine(m)).toContain(SPINNER));
    held.reads[0]?.({ ok: false, reason: "the connection to the runtime was lost" });
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("the connection to the runtime was lost");
    });
    expect(exportLine(m)).not.toContain(SPINNER);
  });

  it("after Escape, a scan started while the export is still unanswered does not spin Export", async () => {
    const held = heldAdmin(MAIN);
    const m = await mountProfiles(held.admin, PHONE);
    await openPage(m);
    await press(m, /Portable export preview/u, () => expect(exportLine(m)).toContain(SPINNER));
    await m.keys("{Escape}");
    await m.view.user.press(m.view.getByRole("button", { name: /Find other tools/u }));
    await m.keys("{Enter}");
    await eventually(() => expect(held.scans).toHaveLength(1));
    await m.settle();
    expect(exportLine(m)).not.toContain(SPINNER);
    held.reads[0]?.();
    await m.settle();
    expect(m.frame()).not.toContain("Review export document");
    expect(exportLine(m)).not.toContain(SPINNER);
    held.scans[0]?.();
  });

  it("a refusal for one profile does not follow the user to another", async () => {
    const held = heldAdmin();
    const m = await mountProfiles(held.admin, PHONE);
    await openPage(m);
    held.hold();
    await press(m, /Portable export preview/u, () => expect(exportLine(m)).toContain(SPINNER));
    held.reads[0]?.();
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("profile main not found");
    });
    await m.keys("{ArrowDown}");
    await eventually(async () => {
      await m.settle();
      expect(held.opens.map((open) => open.id)).toEqual(["alpha"]);
    });
    expect(m.frame()).not.toContain("profile main not found");
    held.opens[0]?.answer();
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toMatch(/Skills +lint/u);
    });
    expect(m.frame()).not.toContain("profile main not found");
  });
});
