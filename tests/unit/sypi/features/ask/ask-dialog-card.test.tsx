import { describe, expect, it } from "vitest";
import { mount } from "./harness.tsx";

const ORIGIN = { id: "notes-plugin", origin: "registry.example/notes" };
const CONFIRM = {
  callId: "dialog-1",
  mode: "single",
  question:
    "Archive the old notes?\nThis moves 14 files to the archive folder. You can undo it from the file list.",
  options: [
    { label: "Archive", description: null },
    { label: "Keep", description: null },
  ],
  recommended: ["Keep"],
  origin: ORIGIN,
} as const;

describe("plugin dialog card", () => {
  it("shows every option of a confirm on a narrow window, with no typing box", async () => {
    const t = await mount({}, { columns: 45, rows: 60 });
    try {
      await t.ask("d1", CONFIRM);
      const frame = t.view.frame();
      expect(frame).toContain("Archive");
      expect(frame).toContain("Keep");
      expect(frame).not.toContain("type your own answer");
      expect(frame).not.toContain("Tab type");
      expect(frame).not.toContain(t.config.get().ask.otherPlaceholder);
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps the recommended option in view when a select is longer than the card", async () => {
    const t = await mount({}, { columns: 45, rows: 24 });
    try {
      const options = Array.from({ length: 12 }, (_, at) => ({
        label: `Folder ${String(at + 1).padStart(2, "0")}`,
        description: null,
      }));
      await t.ask("d1", {
        callId: "dialog-1",
        mode: "single",
        question: "Where?\nPick one",
        options,
        recommended: ["Folder 12"],
        origin: ORIGIN,
      });
      expect(t.view.frame()).toContain("Folder 12");
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps the typing box for an ordinary question and an input dialog", async () => {
    const t = await mount();
    try {
      await t.ask("a1", { ...CONFIRM, callId: "call-1", origin: undefined });
      expect(t.view.frame()).toContain(t.config.get().ask.otherPlaceholder);
      await t.resolve("a1");
      await t.ask("d2", {
        callId: "dialog-2",
        mode: "text",
        question: "Name\nWhat?",
        options: [],
        recommended: [],
        origin: ORIGIN,
      });
      expect(t.view.frame()).toContain(t.config.get().ask.textPlaceholder);
    } finally {
      await t.view.unmount();
    }
  });
});
