import { describe, expect, it } from "vitest";
import { mount } from "./harness.tsx";

const rowWith = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));
/** Rows that carry a box-drawing character. */
const outline = (frame: string): number =>
  frame.split("\n").filter((line) => /[\u2500-\u257f]/u.test(line)).length;

describe("the composer card", () => {
  it("sends with the Send button", async () => {
    const { view, sent } = await mount();
    try {
      await view.user.keyboard("hello");
      await view.user.press(view.getByRole("button", { name: "Send" }));
      expect(sent).toEqual(["hello"]);
    } finally {
      await view.unmount();
    }
  });

  it("renders the two-zone layout with the text field above the bottom toolbar on wide and narrow viewports", async () => {
    const wide = await mount({}, { columns: 120 });
    const narrow = await mount({}, { columns: 50 });
    try {
      const wideFrame = wide.view.frame();
      expect(rowWith(wideFrame, "Send")).toBeGreaterThan(rowWith(wideFrame, "Message SyPi"));
      expect(wideFrame).toContain("ctx 0%");
      const stacked = narrow.view.frame();
      expect(rowWith(stacked, "Send")).toBeGreaterThan(rowWith(stacked, "Message SyPi"));
    } finally {
      await wide.view.unmount();
      await narrow.view.unmount();
    }
  });

  it("draws the model button as the current model's provider, a generic glyph before one is known", async () => {
    const { view, context, settle } = await mount({}, { columns: 120 });
    const toolbarRow = (): string => view.frame().split("\n")[rowWith(view.frame(), "Send")] ?? "";
    try {
      expect(toolbarRow()).toContain("\u25cf");
      context.app.set((s) => ({
        ...s,
        runtime: { profile: "test", workspace: "/w", model: "openrouter/z-ai/glm-5" },
      }));
      await settle();
      expect(toolbarRow()).toContain("\u21c9");
      expect(toolbarRow()).not.toContain("\u25cf");
    } finally {
      await view.unmount();
    }
  });

  it("opens the model picker from its icon button, which carries the label as its name", async () => {
    const { view, actions } = await mount({ ui: { modelLabel: "Pick" } });
    const ran: string[] = [];
    actions.provide({ id: "model.pick", title: "Choose model", run: () => void ran.push("model") });
    try {
      await view.user.press(view.getByRole("button", { name: "Pick" }));
      expect(ran).toEqual(["model"]);
    } finally {
      await view.unmount();
    }
  });

  it("keeps one quiet hint in a wide window, with the keys bound now", async () => {
    const hinted = await mount({}, { columns: 120 });
    const hidden = await mount({ ui: { hints: false } }, { columns: 120 });
    const custom = await mount({ ui: { hintText: "{send} sends" } }, { columns: 120 });
    const phone = await mount({}, { columns: 50 });
    try {
      expect(hinted.view.frame()).toContain("Enter to send");
      expect(hinted.view.frame()).toContain("Shift+Enter");
      expect(hidden.view.frame()).not.toContain("Enter to send");
      expect(custom.view.frame()).toContain("Enter sends");
      expect(phone.view.frame()).not.toContain("Enter to send");
    } finally {
      for (const t of [hinted, hidden, custom, phone]) await t.view.unmount();
    }
  });

  it("names Stop in words while a run is active, whatever ui.labels says", async () => {
    const { view, client } = await mount({ ui: { labels: "none" } });
    try {
      client.push(
        { type: "session.opened", sessionId: "s1", seq: 1, title: "S" },
        { type: "run.started", sessionId: "s1", seq: 2, runId: "r1" },
      );
      client.flush();
      client.switchSession("s1");
      await view.user.keyboard("x");
      expect(view.frame()).toContain("Stop");
    } finally {
      await view.unmount();
    }
  });

  it("offers the attach icon button only where something can attach, under the label setting", async () => {
    const without = await mount();
    const withImages = await mount({ ui: { attachLabel: "Add file" } }, { images: {} });
    try {
      expect(without.view.queryByRole("button", { name: "Attach" })).toBeNull();
      expect(withImages.view.queryByRole("button", { name: "Add file" })).not.toBeNull();
    } finally {
      await without.view.unmount();
      await withImages.view.unmount();
    }
  });

  it("outlines the card for the border setting", async () => {
    // On cells the outline only recolours the half-block edges, which a text frame cannot show; the square route draws it.
    const plain = await mount(
      { composer: { border: "none" }, appearance: { ascii: true } },
      { columns: 120 },
    );
    const line = await mount(
      { composer: { border: "line" }, appearance: { ascii: true } },
      { columns: 120 },
    );
    try {
      expect(outline(line.view.frame())).toBeGreaterThan(outline(plain.view.frame()));
    } finally {
      await plain.view.unmount();
      await line.view.unmount();
    }
  });

  it("shows inline clickable ContextGauge wired to context.open and both Stop and Queue while running", async () => {
    const { view, client, context, actions, settle } = await mount({}, { columns: 120 });
    const opened: string[] = [];
    actions.provide({
      id: "context.open",
      title: "Context window",
      run: () => void opened.push("context"),
    });
    try {
      context.app.set((s) => ({
        ...s,
        context: { percent: 42, certainty: "known" },
      }));
      await settle();
      expect(view.frame()).toContain("ctx 42%");
      await view.user.press(view.getByRole("button", { name: /Context window/u }));
      expect(opened).toEqual(["context"]);

      client.push(
        { type: "session.opened", sessionId: "s1", seq: 1, title: "S" },
        { type: "run.started", sessionId: "s1", seq: 2, runId: "r1" },
      );
      client.flush();
      client.switchSession("s1");
      await settle();
      const runningRow = view.frame().split("\n")[rowWith(view.frame(), "Stop")] ?? "";
      expect(runningRow).toContain("Stop");
      expect(runningRow).toContain("Queue");
    } finally {
      await view.unmount();
    }
  });
});
