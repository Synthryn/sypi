import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "./harness.tsx";

// The double-press window is wall time: it stands still, so two presses are always "quick".
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

describe("composer.doubleEscape", () => {
  it("opens the session tree on two quick Escapes of an empty composer only", async () => {
    const { view, actions } = await mount({ composer: { doubleEscape: "tree" } });
    const opened: string[] = [];
    actions.provide({ id: "session.tree", title: "Tree", run: () => void opened.push("tree") });
    try {
      await view.user.keyboard("{Escape}");
      expect(opened).toEqual([]);
      await view.user.keyboard("{Escape}");
      expect(opened).toEqual(["tree"]);
      await view.user.keyboard("x{Escape}{Escape}");
      expect(opened).toEqual(["tree"]);
    } finally {
      await view.unmount();
    }
  });

  it("does nothing while the setting is none", async () => {
    const { view, actions } = await mount();
    const opened: string[] = [];
    actions.provide({ id: "session.tree", title: "Tree", run: () => void opened.push("tree") });
    try {
      await view.user.keyboard("{Escape}{Escape}");
      expect(opened).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("runs the rewind command of whichever package provides one", async () => {
    const { view, actions } = await mount({ composer: { doubleEscape: "rewind" } });
    const opened: string[] = [];
    actions.provide({
      id: "plugin.command.some-package.rewind",
      title: "Rewind",
      run: () => void opened.push("rewind"),
    });
    try {
      await view.user.keyboard("{Escape}{Escape}");
      expect(opened).toEqual(["rewind"]);
    } finally {
      await view.unmount();
    }
  });
});
