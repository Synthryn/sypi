import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import { noteKey } from "../../../../../apps/sypi/src/actions/chord-hint.tsx";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { COMMAND, EDIT, mount } from "./harness.tsx";

const GUARD = { ask: { permissionGuardMillis: 1000 } };

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

const numbered = (changed: readonly number[] = []) =>
  Array.from({ length: 20 }, (_, i) => `line ${i}${changed.includes(i) ? " new" : ""}\n`).join("");
const preview = changePreview("src/app.ts", numbered(), numbered([2, 15]));
if (preview === undefined) throw new Error("the sample edit changes nothing");
const TWO: ApprovalDetail = { ...EDIT, diff: preview };

/** Plays the guard out and lets the card hear of it. */
const wait = async (t: Awaited<ReturnType<typeof mount>>) => {
  await vi.advanceTimersByTimeAsync(1000);
  await t.refresh();
};

describe("a card that has just appeared", () => {
  it("lets no key or button apply or change a review until the guard has passed", async () => {
    const t = await mount({ ...GUARD, layout: { dockMaxRows: 60 } }, 50);
    try {
      await t.ask("a1", TWO);
      await t.view.findByText(/Change 1 of 2/u);
      await t.view.user.keyboard(" ");
      await t.view.user.keyboard("r");
      await t.view.user.keyboard("{Enter}");
      await t.view.user.press(t.view.getByRole("button", { name: /Apply 2 of 2/u }));
      expect(t.control.answers).toEqual([]);
      expect(t.view.frame()).toContain("Apply 2 of 2");
      await wait(t);
      await t.view.user.keyboard("{Enter}");
      expect(t.control.answers).toEqual([["a1", "once"]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("is not applied by an Enter held past the guard, only by one after a pause", async () => {
    const t = await mount({ ...GUARD, layout: { dockMaxRows: 60 } }, 50);
    try {
      await t.ask("a1", TWO);
      await t.view.findByText(/Change 1 of 2/u);
      // A terminal without key repeat reports sends presses; the app's key listener hears each.
      const enter = async () => {
        noteKey({ key: "Enter", modifiers: [], eventType: "press" });
        await t.view.user.keyboard("{Enter}");
      };
      for (let held = 0; held < 50; held++) {
        await enter();
        await vi.advanceTimersByTimeAsync(30);
        await t.refresh();
      }
      expect(t.control.answers).toEqual([]);
      await wait(t);
      await enter();
      expect(t.control.answers).toEqual([["a1", "once"]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("is not answered by the second press that answered the one before it", async () => {
    const t = await mount(GUARD);
    try {
      await t.ask("a1", COMMAND);
      await t.ask("a2", COMMAND);
      await wait(t);
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      await t.resolve("a1");
      // The second click of a double click, then Enter repeated and the chord held.
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      await t.view.user.keyboard("{Enter}{Enter}");
      await t.actions.run("approval.allowOnce");
      expect(t.control.answers).toEqual([["a1", "once"]]);
      await wait(t);
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      expect(t.control.answers).toEqual([
        ["a1", "once"],
        ["a2", "once"],
      ]);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("a command on a short window", () => {
  const long: ApprovalDetail = {
    ...COMMAND,
    critical: "it removes files",
    createsFolders: ["/work/one", "/work/two"],
    arguments: `command: ${Array.from({ length: 4 }, (_, i) => `step-${i} ${"x".repeat(40)}`).join(" && ")} && rm -rf /tmp/last\ndirectory: /work/project`,
  };

  it.each(["full", "minimal"])(
    "is allowed only once its end has been scrolled to, by keys alone (%s)",
    async (mode) => {
      const t = await mount({ ui: { mode } }, 14, 60);
      try {
        await t.ask("a1", long);
        await t.ask("a2", long);
        expect(t.view.frame()).not.toContain("rm -rf");
        // The first answer may only open what the card clipped.
        await t.actions.run("approval.allowOnce");
        await t.refresh();
        await t.actions.run("approval.allowOnce");
        expect(t.control.answers).toEqual([]);
        expect(t.view.frame()).toContain("More below");
        let seen = false;
        for (let step = 0; step < 40 && t.view.frame().includes("More below"); step++) {
          await t.actions.run("approval.scrollDown");
          await t.refresh();
          seen ||= t.view.frame().includes("rm -rf");
        }
        expect(seen).toBe(true);
        await t.actions.run("approval.allowOnce");
        expect(t.control.answers).toEqual([["a1", "once"]]);
      } finally {
        await t.view.unmount();
      }
    },
  );

  it("can be refused at once", async () => {
    const t = await mount({}, 14, 60);
    try {
      await t.ask("a1", long);
      await t.actions.run("approval.deny");
      expect(t.control.answers).toEqual([["a1", "deny"]]);
    } finally {
      await t.view.unmount();
    }
  });
});
