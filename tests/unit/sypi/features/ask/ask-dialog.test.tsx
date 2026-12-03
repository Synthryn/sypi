import { describe, expect, it } from "vitest";
import { mount } from "./harness.tsx";

const ORIGIN = { id: "notes-plugin", origin: "registry.example/notes" };

describe("plugin dialogs", () => {
  it("shows a select with the asker's name and answers with the chosen option", async () => {
    const t = await mount();
    try {
      await t.ask("d1", {
        callId: "dialog-1",
        mode: "single",
        question: "Pick a folder\nWhere should notes go?",
        options: [
          { label: "docs", description: null },
          { label: "notes", description: null },
        ],
        recommended: [],
        origin: ORIGIN,
      });
      const frame = t.view.frame();
      expect(frame).toContain("Question");
      expect(frame).not.toContain("Permission");
      expect(frame).toContain("notes-plugin");
      expect(frame).toContain("registry.example/notes");
      expect(frame).toContain("Where should notes go?");
      await t.keys("2{Enter}");
      expect(t.control.answers).toEqual([["d1", { selected: ["notes"], text: "" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("answers a multiple select with every ticked option", async () => {
    const t = await mount();
    try {
      await t.ask("d1", {
        callId: "dialog-1",
        mode: "multiple",
        question: "Which?\nPick any",
        options: [
          { label: "a", description: null },
          { label: "b", description: null },
          { label: "c", description: null },
        ],
        recommended: [],
        origin: ORIGIN,
      });
      await t.keys("1");
      await t.keys("3");
      await t.keys("{Enter}");
      expect(t.control.answers).toEqual([["d1", { selected: ["a", "c"], text: "" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("a confirm starts on its recommended decline, so Enter declines and choosing the first confirms", async () => {
    const t = await mount();
    try {
      const confirm = {
        callId: "dialog-1",
        mode: "single",
        question: "Delete?\nThis removes it.",
        options: [
          { label: "Yes", description: null },
          { label: "No", description: null },
        ],
        recommended: ["No"],
        origin: ORIGIN,
      } as const;
      await t.ask("d1", confirm);
      await t.keys("{Enter}");
      await t.resolve("d1");
      await t.ask("d2", confirm);
      await t.keys("1{Enter}");
      expect(t.control.answers).toEqual([
        ["d1", { selected: ["No"], text: "" }],
        ["d2", { selected: ["Yes"], text: "" }],
      ]);
    } finally {
      await t.view.unmount();
    }
  });

  it("takes a typed line for an input dialog", async () => {
    const t = await mount();
    try {
      await t.ask("d1", {
        callId: "dialog-1",
        mode: "text",
        question: "Name\nWhat is it called?",
        options: [],
        recommended: [],
        origin: ORIGIN,
      });
      expect(t.view.frame()).toContain("notes-plugin");
      await t.keys("hello{Enter}");
      expect(t.control.answers).toEqual([["d1", { selected: [], text: "hello" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("counts down to the deadline, dismisses with Escape as a null answer, and clears when resolved", async () => {
    const t = await mount();
    try {
      await t.ask(
        "d1",
        {
          callId: "dialog-1",
          mode: "single",
          question: "Continue?\nReally",
          options: [{ label: "Ok", description: null }],
          recommended: [],
          origin: ORIGIN,
        },
        Date.now() + 90_000,
      );
      expect(t.view.frame()).toContain("1:");
      await t.keys("{Escape}");
      expect(t.control.answers).toEqual([["d1", null]]);
      await t.resolve("d1");
      expect(t.view.frame()).not.toContain("Continue?");
    } finally {
      await t.view.unmount();
    }
  });
});
