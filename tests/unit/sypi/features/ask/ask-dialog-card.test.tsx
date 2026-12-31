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

  it("starts a long select at its question and brings the option under the cursor into view", async () => {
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
      // It may allow something, so it is read from its top; the recommended option is the last.
      expect(t.view.frame()).toContain("Where?");
      expect(t.view.frame()).toContain("Show rest");
      await t.keys("{ArrowUp}");
      expect(t.view.frame()).toContain("Folder 11");
    } finally {
      await t.view.unmount();
    }
  });

  it("counts down to the answer a timeout gives, and says it asks again when a timeout answers nothing", async () => {
    const t = await mount();
    try {
      const { countdown, asksAgain } = t.config.get().ask;
      const [answersIn = ""] = countdown.split("{time}");
      expect(answersIn).not.toBe("");
      await t.ask("d1", CONFIRM, Date.now() + 90_000);
      expect(t.view.frame()).toContain(`${answersIn}1:`);
      expect(t.view.frame()).not.toContain(asksAgain);
      await t.resolve("d1");
      // The folder-permission card: its timeout is no answer, so nothing counts down to one.
      await t.ask("d2", { ...CONFIRM, timeoutAnswersNothing: true }, Date.now() + 90_000);
      expect(t.view.frame()).not.toContain(answersIn);
      expect(t.view.frame()).toContain(asksAgain);
    } finally {
      await t.view.unmount();
    }
  });

  it.each([36, 45, 50])(
    "keeps the whole asks-again sentence and the whole title on a phone %i columns wide",
    async (columns) => {
      const t = await mount({}, { columns, rows: 40 });
      try {
        const { asksAgain, title } = t.config.get().ask;
        await t.ask("d1", { ...CONFIRM, timeoutAnswersNothing: true }, Date.now() + 90_000);
        // The sentence may wrap: compare the card's words, not its rows.
        const words = t.view
          .frame()
          .split("\n")
          // The card's rounded frame is drawn in half blocks at each row's ends.
          .map((row) => row.replace(/[│\u2580-\u259F]/g, " ").trim())
          .join(" ")
          .replace(/\s+/g, " ");
        expect(words).toContain(asksAgain);
        expect(t.view.frame()).toContain(title);
      } finally {
        await t.view.unmount();
      }
    },
  );

  it("keeps the typing box for an ordinary question and an input dialog", async () => {
    const t = await mount();
    try {
      const { origin: _plugin, ...ordinary } = CONFIRM;
      await t.ask("a1", { ...ordinary, callId: "call-1" });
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
