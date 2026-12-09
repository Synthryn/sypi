import { describe, expect, it, vi } from "vitest";
import { folder, mount, PROBE, script } from "./harness.tsx";

const open = async (settings: Record<string, Record<string, unknown>>) => {
  const bin = folder();
  const t = await mount({
    ...settings,
    panes: { ...settings["panes"], lazygitCommand: script(bin, "fakegit", PROBE) },
  });
  await t.actions.run("panes.lazygit.open");
  await t.settle();
  await vi.waitFor(() => expect(t.view.frame()).toContain("MARK-fakegit"));
  return t;
};

describe("panes in the minimal interface", () => {
  it("covers the conversation and uses the whole width", async () => {
    const t = await open({ ui: { mode: "minimal" } });
    try {
      const frame = t.view.frame();
      expect(frame).not.toContain("TRANSCRIPT");
      expect(t.app.get().paneFullscreen).toBe(true);
      expect(/SIZE=\d+ (\d+)/u.exec(frame)?.[1]).toBeDefined();
      expect(Number(/SIZE=\d+ (\d+)/u.exec(frame)?.[1])).toBeGreaterThan(110);
    } finally {
      await t.view.unmount();
    }
  });

  it("Full still opens it beside the conversation", async () => {
    const t = await open({});
    try {
      expect(t.view.frame()).toContain("TRANSCRIPT");
    } finally {
      await t.view.unmount();
    }
  });
});

describe.each([
  ["pane.escape", "leaving the pane"],
  ["panes.fullscreen", "leaving full screen"],
])("%s (%s)", (action) => {
  it("closes the pane in Minimal and shows the conversation", async () => {
    const t = await open({ ui: { mode: "minimal" } });
    try {
      await t.actions.run(action);
      await t.settle();
      const frame = t.view.frame();
      expect(frame).toContain("TRANSCRIPT");
      expect(frame).not.toContain("MARK-fakegit");
      expect(t.app.get().paneFullscreen).toBe(false);
      // Nothing is left docked out of sight: opening it again covers the conversation anew.
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      expect(t.app.get().paneFullscreen).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps the pane docked beside the conversation in Full", async () => {
    const t = await open({ panes: { fullscreen: true } });
    try {
      await t.actions.run(action);
      await t.settle();
      const frame = t.view.frame();
      expect(frame).toContain("TRANSCRIPT");
      expect(frame).toContain("MARK-fakegit");
    } finally {
      await t.view.unmount();
    }
  });
});
