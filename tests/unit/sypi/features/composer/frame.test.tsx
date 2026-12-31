import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "./harness.tsx";

const rowWith = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));
const outline = (frame: string): number =>
  frame.split("\n").filter((line) => /[\u2500-\u257f]/u.test(line)).length;

describe("the composer card", () => {
  afterEach(() => vi.unstubAllEnvs());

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
      expect(wideFrame).not.toContain("ctx");
      const stacked = narrow.view.frame();
      expect(rowWith(stacked, "Send")).toBeGreaterThan(rowWith(stacked, "Message SyPi"));
    } finally {
      await wide.view.unmount();
      await narrow.view.unmount();
    }
  });

  it("draws no hint beside Send unless the setting words one, with the keys bound now", async () => {
    vi.stubEnv("TERM_PROGRAM", "ghostty");
    vi.stubEnv("TMUX", "");
    const plain = await mount({}, { columns: 120 });
    const hidden = await mount(
      { ui: { hints: false, hintText: "{newline} newline" } },
      { columns: 120 },
    );
    const named = await mount({ ui: { hintText: "{newline} newline" } }, { columns: 120 });
    const custom = await mount({ ui: { hintText: "{send} sends" } }, { columns: 120 });
    const phone = await mount({ ui: { hintText: "{newline} newline" } }, { columns: 50 });
    try {
      expect(plain.view.frame()).toContain("Send");
      expect(plain.view.frame()).not.toContain("newline");
      expect(hidden.view.frame()).not.toContain("newline");
      expect(named.view.frame()).toContain("Shift+Enter newline");
      expect(custom.view.frame()).toContain("Enter sends");
      expect(phone.view.frame()).not.toContain("newline");
    } finally {
      for (const t of [plain, hidden, named, custom, phone]) await t.view.unmount();
    }
  });

  it("in VS Code names a newline key that arrives there", async () => {
    vi.stubEnv("TERM_PROGRAM", "vscode");
    const { view } = await mount({ ui: { hintText: "{newline} newline" } }, { columns: 120 });
    try {
      expect(view.frame()).toContain("Alt+Enter newline");
    } finally {
      await view.unmount();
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

  it("leaves the context use to the status line, Send quiet with its key inside, Stop and Queue while running", async () => {
    const { view, client, context, settle } = await mount({}, { columns: 120 });
    try {
      context.app.set((s) => ({
        ...s,
        context: { percent: 42, certainty: "known" },
      }));
      await settle();
      const sendRow = view.frame().split("\n")[rowWith(view.frame(), "Send")] ?? "";
      expect(sendRow).toMatch(/Send\s+\u23ce/u);
      expect(view.frame()).not.toContain("42%");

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
