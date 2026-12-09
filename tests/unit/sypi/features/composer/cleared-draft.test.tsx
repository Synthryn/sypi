import { describe, expect, it } from "vitest";
import { mount } from "./harness.tsx";

describe("a cleared draft", () => {
  it("Up brings back a draft one edit wiped out, once, before any sent prompt", async () => {
    const { view, client } = await mount();
    try {
      client.switchSession("a");
      await view.user.keyboard("sent{Enter}");
      await view.user.keyboard("a draft worth keeping{Shift>}{Home}{/Shift}{Backspace}");
      expect(view.frame()).not.toContain("worth keeping");
      await view.user.keyboard("{ArrowUp}");
      expect(view.frame()).toContain("a draft worth keeping");
      // Cleared again, Up goes on to history as it always did.
      await view.user.keyboard("{Shift>}{Home}{/Shift}{Backspace}{ArrowUp}{ArrowUp}");
      expect(view.frame()).toContain("sent");
    } finally {
      await view.unmount();
    }
  });

  it("deleting one character at a time keeps nothing for Up to restore", async () => {
    const { view, client } = await mount();
    try {
      client.switchSession("a");
      await view.user.keyboard("sent{Enter}");
      await view.user.keyboard("ab{Backspace}{Backspace}{ArrowUp}");
      expect(view.frame()).toContain("sent");
      expect(view.frame()).not.toContain("ab");
    } finally {
      await view.unmount();
    }
  });
});

describe("an interface switch", () => {
  it("keeps the unsent draft and the sent history from Full to Minimal and back", async () => {
    const { view, client, configStore, settle } = await mount();
    try {
      client.switchSession("a");
      await view.user.keyboard("sent before{Enter}");
      await view.user.keyboard("half typed");
      for (const mode of ["minimal", "full"] as const) {
        configStore.set((c) => ({ ...c, ui: { ...c.ui, mode } }));
        await settle();
        expect(view.frame()).toContain("half typed");
      }
      await view.user.keyboard("{Shift>}{Home}{/Shift}{Backspace}{ArrowUp}");
      expect(view.frame()).toContain("half typed");
      await view.user.keyboard("{Shift>}{Home}{/Shift}{Backspace}{ArrowUp}{ArrowUp}");
      expect(view.frame()).toContain("sent before");
    } finally {
      await view.unmount();
    }
  });
});
