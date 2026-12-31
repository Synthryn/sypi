import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shellKeys } from "../../../../apps/sypi/src/shell/shell-keys.ts";
import { modalsOpen } from "../../../../apps/sypi/src/ui/modals-open.ts";
import { shippedActionRegistry } from "../../../helpers/shipped-actions.ts";
import { changePreview } from "../../../../packages/runtime/src/service/approval-preview.ts";
import { COMMAND, EDIT, mount } from "../features/approvals/harness.tsx";

let day = 0;
beforeEach(() => {
  // A day later each time: an Escape of one test must not be held down into the next.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2040, 0, ++day) });
});
afterEach(() => {
  modalsOpen.set(0);
  vi.useRealTimers();
});

const { onKeyDownCapture } = shellKeys(shippedActionRegistry(), false);
/** Presses Escape as the shell gets it first; whether it goes on to the app's key bindings, which stop the run. */
const goesOn = (): boolean => {
  const event = {
    key: "Escape",
    shortcutKey: "Escape",
    modifiers: [],
    preventDefault: vi.fn<() => void>(),
    stopPropagation: vi.fn<() => void>(),
  };
  onKeyDownCapture(event);
  return event.preventDefault.mock.calls.length === 0;
};
/** Many terminals send a held key as presses: the first repeat after half a second, then many. */
const goesOnWhileHeld = (): boolean[] => {
  vi.advanceTimersByTime(500);
  return Array.from({ length: 20 }, () => {
    vi.advanceTimersByTime(40);
    return goesOn();
  });
};

const lines = (word: string): string =>
  Array.from({ length: 30 }, (_, at) => `${at === 2 || at === 25 ? word : "row"}${at}\n`).join("");

describe("an Escape that closed something", () => {
  it("does nothing more while it is held down, and stops the run when pressed again", () => {
    expect(goesOn()).toBe(true);
    modalsOpen.set(1);
    expect(goesOn()).toBe(true);
    modalsOpen.set(0);
    expect(goesOnWhileHeld()).not.toContain(true);
    vi.advanceTimersByTime(1000);
    expect(goesOn()).toBe(true);
  });

  it("closes the note of a denial, and nothing behind it", async () => {
    const t = await mount({}, 30, 100);
    try {
      await t.ask("a1", COMMAND);
      t.approvals.startNote("a1");
      await t.refresh();
      await t.view.user.keyboard("no");
      expect(t.approvals.ui.get().note?.text).toBe("no");
      await t.view.user.keyboard("{Escape}");
      expect(t.approvals.ui.get().note).toBeUndefined();
      expect(t.control.answers).toEqual([]);
      expect(goesOnWhileHeld()).not.toContain(true);
    } finally {
      await t.view.unmount();
    }
  });

  it("leaves the menu, the rewritten text and the review, each with a press of its own", async () => {
    const diff = changePreview("src/app.ts", lines("old"), lines("new"));
    if (diff === undefined) throw new Error("no change");
    const t = await mount({}, 40, 100);
    const escape = async (): Promise<void> => {
      vi.advanceTimersByTime(5000);
      await t.view.user.keyboard("{Escape}");
    };
    try {
      await t.ask("a1", { ...EDIT, diff });
      const editing = (): boolean => t.approvals.review.state.get().editing;
      const reviewing = (): boolean => t.view.frame().includes("Change 1 of 2");
      t.approvals.review.startEdit();
      await t.refresh();
      expect(editing()).toBe(true);
      await escape();
      expect(editing()).toBe(false);
      expect(goesOnWhileHeld()).not.toContain(true);
      await t.refresh();
      expect(reviewing()).toBe(true);
      await escape();
      await t.refresh();
      expect(reviewing()).toBe(false);
      expect(goesOnWhileHeld()).not.toContain(true);
      await t.view.user.press(t.view.getByRole("button", { name: "More answers" }));
      expect(t.view.queryByRole("menu")).not.toBeNull();
      await escape();
      expect(t.view.queryByRole("menu")).toBeNull();
      expect(goesOnWhileHeld()).not.toContain(true);
      vi.advanceTimersByTime(1000);
      expect(goesOn()).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });
});
