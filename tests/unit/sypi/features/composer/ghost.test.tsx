import { describe, expect, it } from "vitest";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mount, type Mounted } from "./harness.tsx";

const offer = (mounted: Mounted, text: string): void =>
  mounted.context.app.set((state) => ({ ...state, composerGhost: text }));

describe("a package's suggested message", () => {
  it("is drawn in the empty box and Tab puts it there as text", async () => {
    const mounted = await mount();
    const { view, client } = mounted;
    try {
      client.switchSession("a");
      offer(mounted, "run the tests");
      await mounted.settle();
      expect(view.frame()).toContain("run the tests");
      expect(selectDraft(client.get(), "a")).toBe("");
      await view.user.keyboard("{Tab}");
      expect(selectDraft(client.get(), "a")).toBe("run the tests");
    } finally {
      await view.unmount();
    }
  });

  it("is dismissed by typing, and does not come back when the box is emptied", async () => {
    const mounted = await mount();
    const { view, client } = mounted;
    try {
      client.switchSession("a");
      offer(mounted, "run the tests");
      await mounted.settle();
      await view.user.keyboard("x");
      expect(view.frame()).not.toContain("run the tests");
      await view.user.keyboard("{Backspace}");
      expect(view.frame()).not.toContain("run the tests");
      await view.user.keyboard("{Tab}");
      expect(selectDraft(client.get(), "a")).not.toContain("run the tests");
      // A different suggestion is a new offer.
      offer(mounted, "ship it");
      await mounted.settle();
      expect(view.frame()).toContain("ship it");
    } finally {
      await view.unmount();
    }
  });
});
