import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import type { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { mount } from "./harness.tsx";

const SHIFT_ENTER = "\u001b[13;2u";
const paste = (text: string): string => `\u001b[200~${text}\u001b[201~`;

/** Rows of the composer card, from its text to the row holding Send or Stop. */
function cardRows(frame: string): number {
  const lines = frame.split("\n");
  const top = lines.findIndex((l) => l.trim() !== "");
  const bottom = lines.findLastIndex((l) => /Send|Stop/u.test(l));
  return bottom - top + 1;
}

const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

const popoverRows = (frame: string): number =>
  frame.split("\n").filter((l) => /^\s*│[\s▐]*(?:\S{1,2}\s+)?\/\w+/u.test(l)).length;

const numbered = (count: number): string =>
  Array.from({ length: count }, (_, i) => `row${i + 1}`).join(SHIFT_ENTER);

function startRun(client: ReturnType<typeof createClientStore>, finished?: "done"): void {
  client.push(
    { type: "session.opened", sessionId: "s1", seq: 1, title: "S" },
    { type: "run.started", sessionId: "s1", seq: 2, runId: "r1" },
    ...(finished === undefined
      ? []
      : [
          { type: "run.finished" as const, sessionId: "s1", seq: 3, runId: "r1", status: finished },
        ]),
  );
  client.flush();
  client.switchSession("s1");
}

describe("composer submit while a command waits", () => {
  it("clears a command's text at once so the next can be typed, and a second Enter does not run it twice", async () => {
    const m = await mount();
    try {
      let release!: () => void;
      const gate = new Promise<void>((done) => {
        release = done;
      });
      const runs: string[] = [];
      m.actions.provide({
        id: "waiting.command",
        title: "Waiting",
        slash: ["waiting-command"],
        run: async () => {
          runs.push("/waiting-command");
          await gate;
          return { ok: true };
        },
      });
      await m.view.user.keyboard("/waiting-command");
      await m.view.user.keyboard("{Enter}");
      await m.view.user.keyboard("{Enter}");
      expect(runs).toEqual(["/waiting-command"]);
      expect(m.view.frame()).not.toContain("/waiting-command");
      await m.view.user.keyboard("/next");
      expect(m.view.frame()).toContain("/next");
      release();
      await m.settle();
      await m.settle();
      expect(m.view.frame()).toContain("/next");
    } finally {
      await m.view.unmount();
    }
  });
});

describe("composer", () => {
  it("grows from the minimum to the maximum rows, then scrolls to the caret", async () => {
    const { view } = await mount();
    try {
      const empty = cardRows(view.frame());
      await view.user.keyboard(numbered(5));
      const five = cardRows(view.frame());
      await view.user.keyboard(`${SHIFT_ENTER}${numbered(14)}`);
      const frame = view.frame();
      expect(five).toBe(empty + 4);
      expect(cardRows(frame)).toBe(empty + 7);
      expect(frame).toContain("row14");
      expect(frame).not.toMatch(/row1\b/u);
    } finally {
      await view.unmount();
    }
  });

  it("counts soft-wrapped text toward the height", async () => {
    const { view } = await mount();
    try {
      const empty = cardRows(view.frame());
      await view.user.keyboard("word ".repeat(60));
      expect(cardRows(view.frame())).toBeGreaterThan(empty);
    } finally {
      await view.unmount();
    }
  });

  it("rewraps to a resized window", async () => {
    const { view, settle } = await mount({}, { columns: 120 });
    try {
      await view.user.keyboard("word ".repeat(30));
      const wide = cardRows(view.frame());
      await view.user.resize(40, 34);
      await settle();
      expect(cardRows(view.frame())).toBeGreaterThan(wide);
    } finally {
      await view.unmount();
    }
  });

  it("changing the row settings changes the height live", async () => {
    const { view, configStore, settle } = await mount();
    try {
      const before = cardRows(view.frame());
      configStore.set(testConfig({ composer: { minRows: 5 } }));
      await settle();
      expect(cardRows(view.frame())).toBe(before + 4);
      await view.user.keyboard(numbered(12));
      const capped = cardRows(view.frame());
      configStore.set(testConfig({ composer: { minRows: 5, maxRows: 6 } }));
      await settle();
      expect(cardRows(view.frame())).toBe(capped - 2);
    } finally {
      await view.unmount();
    }
  });

  it("Enter sends the text and clears the box; Shift+Enter inserts a newline instead", async () => {
    const { view, sent } = await mount();
    try {
      await view.user.keyboard(`first${SHIFT_ENTER}second`);
      expect(sent).toEqual([]);
      expect(rowOf(view.frame(), "second")).toBe(rowOf(view.frame(), "first") + 1);
      await view.user.keyboard("{Enter}");
      expect(sent).toEqual(["first\nsecond"]);
      expect(view.frame()).toContain("Message SyPi");
      expect(view.frame()).not.toContain("second");
    } finally {
      await view.unmount();
    }
  });

  it("the configured chord also inserts a newline", async () => {
    const { view, sent } = await mount();
    try {
      await view.user.keyboard("one\u001b[13;3utwo");
      expect(sent).toEqual([]);
      expect(rowOf(view.frame(), "two")).toBe(rowOf(view.frame(), "one") + 1);
    } finally {
      await view.unmount();
    }
  });

  it("the send button turns into Stop while a run is active and stops it", async () => {
    const { view, client, sent, stops } = await mount();
    try {
      expect(view.frame()).toContain("Send");
      startRun(client);
      await view.user.keyboard("x");
      expect(view.frame()).toContain("Stop");
      // Escape stops the run, but no key cap for it sits between Stop and Queue.
      expect(view.frame()).not.toMatch(/Escape|esc/iu);
      expect(view.frame()).not.toContain("Send");
      await view.user.press(view.getByRole("button", { name: "Stop" }));
      expect(stops).toEqual([1]);
      expect(sent).toEqual([]);
      client.push({ type: "run.finished", sessionId: "s1", seq: 3, runId: "r1", status: "done" });
      client.flush();
      await view.user.keyboard("y");
      expect(view.frame()).toContain("Send");
    } finally {
      await view.unmount();
    }
  });

  it("a large paste collapses into a chip, sends in full and expands on demand", async () => {
    const { view, sent } = await mount();
    try {
      const text = numbered(12).replaceAll(SHIFT_ENTER, "\n");
      await view.user.keyboard(`see: ${paste(text)}`);
      // The menu asks first; Enter keeps the highlighted chip.
      expect(view.frame()).toContain("Keep as chip");
      await view.user.keyboard("{Enter}");
      expect(view.frame()).toContain("Pasted 12 lines");
      expect(view.frame()).not.toContain("row7");
      await view.user.keyboard("{Enter}");
      expect(sent).toEqual([`see: ${text}`]);

      await view.user.keyboard(paste(text));
      await view.user.keyboard("{Escape}");
      await view.user.press(view.getByRole("button", { name: "Pasted 12 lines" }));
      expect(view.frame()).not.toContain("Pasted 12");
      expect(view.frame()).toContain("row1");
    } finally {
      await view.unmount();
    }
  });

  it("a large Unicode paste stays literal: CJK, emoji and combining marks are sent byte for byte", async () => {
    const { view, sent } = await mount();
    try {
      const text = Array.from(
        { length: 12 },
        (_, i) => `行${i + 1} 😀 e\u0301 \u{1F468}\u200D\u{1F469}`,
      ).join("\n");
      await view.user.keyboard(paste(text));
      await view.user.keyboard("{Enter}");
      expect(view.frame()).toContain("Pasted 12 lines");
      await view.user.keyboard("{Enter}");
      expect(sent).toEqual([text]);
    } finally {
      await view.unmount();
    }
  });

  it("a short paste stays as typed", async () => {
    const { view } = await mount();
    try {
      await view.user.keyboard(paste("a\nb\nc"));
      expect(view.frame()).not.toContain("Pasted");
      expect(view.frame()).toContain("c");
    } finally {
      await view.unmount();
    }
  });

  it("each session keeps its own draft across a switch", async () => {
    const { view, client } = await mount();
    try {
      client.switchSession("a");
      await view.user.keyboard("alpha draft");
      client.switchSession("b");
      await view.user.advanceTime(0);
      expect(view.frame()).toContain("Message SyPi");
      await view.user.keyboard("beta draft");
      client.switchSession("a");
      await view.user.advanceTime(0);
      expect(view.frame()).toContain("alpha draft");
      expect(view.frame()).not.toContain("beta draft");
      client.switchSession("b");
      await view.user.advanceTime(0);
      expect(view.frame()).toContain("beta draft");
    } finally {
      await view.unmount();
    }
  });

  it("Up and Down recall sent prompts per session and restore the unsent draft", async () => {
    const { view, client } = await mount();
    try {
      client.switchSession("a");
      await view.user.keyboard("one{Enter}two{Enter}");
      client.switchSession("b");
      await view.user.keyboard("{ArrowUp}");
      expect(view.frame()).toContain("Message SyPi");
      client.switchSession("a");
      await view.user.keyboard("half typed{ArrowUp}");
      expect(view.frame()).toContain("two");
      await view.user.keyboard("{ArrowUp}");
      expect(view.frame()).toContain("one");
      expect(view.frame()).not.toContain("two");
      await view.user.keyboard("{ArrowDown}");
      expect(view.frame()).toContain("two");
      await view.user.keyboard("{ArrowDown}");
      expect(view.frame()).toContain("half typed");
    } finally {
      await view.unmount();
    }
  });
});

describe("composer slash completion", () => {
  it("/mo lists the matching commands and Enter inserts the first", async () => {
    const { view, sent } = await mount();
    try {
      await view.user.keyboard("/mo");
      expect(view.frame()).toContain("Choose model");
      expect(view.frame()).toContain("/move");
      expect(view.frame()).not.toContain("Switch theme");
      await view.user.keyboard("{Enter}");
      expect(view.frame()).toContain("/model");
      expect(view.frame()).not.toContain("Choose model");
      expect(sent).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("an exact command name outranks the longer commands it begins", async () => {
    const { view } = await mount({
      actions: { commands: { "help.open": { rename: "pr", title: "Pick a request" } } },
    });
    try {
      await view.user.keyboard("/pr");
      const frame = view.frame();
      expect(frame).toContain("/profile");
      expect(frame.indexOf("Pick a request")).toBeLessThan(frame.indexOf("Switch profile"));
      await view.user.keyboard("{Enter}");
      expect(view.frame()).toContain("Help is not available yet");
      expect(view.frame()).not.toContain("Switch profile is not available");
    } finally {
      await view.unmount();
    }
  });

  it("shows aliases, filters fuzzily and moves the choice with the arrows", async () => {
    const { view } = await mount();
    try {
      await view.user.keyboard("/cd");
      expect(view.frame()).toContain("/move");
      await view.user.keyboard("{Backspace}{Backspace}{ArrowDown}{Tab}");
      const frame = view.frame();
      expect(frame).not.toContain("Choose model");
      // The draft row holds only the command; the composer wears no focus border.
      expect(frame).toMatch(/^\s*[▐▌]?\s*\/[a-z]+\s*$/mu);
    } finally {
      await view.unmount();
    }
  });

  it("Escape closes the popover and keeps the text", async () => {
    const { view } = await mount();
    try {
      await view.user.keyboard("/mo");
      expect(view.frame()).toContain("Choose model");
      await view.user.keyboard("{Escape}");
      expect(view.frame()).not.toContain("Choose model");
      expect(view.frame()).toContain("/mo");
    } finally {
      await view.unmount();
    }
  });

  it("the popover row limit and matching mode are settings", async () => {
    const wide = await mount();
    const narrow = await mount({ composer: { completionRows: 2, completionMatch: "prefix" } });
    try {
      await wide.view.user.keyboard("/");
      await narrow.view.user.keyboard("/");
      expect(popoverRows(wide.view.frame())).toBeGreaterThan(2);
      expect(popoverRows(narrow.view.frame())).toBe(2);
      await narrow.view.user.keyboard("dl");
      expect(narrow.view.frame()).not.toContain("Choose model");
    } finally {
      await wide.view.unmount();
      await narrow.view.unmount();
    }
  });

  it("a typed command runs its action and a refusal shows the reason with the text gone", async () => {
    const { view, sent } = await mount();
    try {
      await view.user.keyboard("/new now{Enter}");
      expect(sent).toEqual([]);
      expect(view.frame()).toContain("New session is not available yet");
      expect(view.frame()).not.toContain("/new now");
    } finally {
      await view.unmount();
    }
  });

  it("keeps a refusal that offers a fix until the person takes it", async () => {
    const m = await mount({ toasts: { durationMs: 1 } });
    try {
      let fixed = 0;
      m.actions.provide({ id: "fix.it", title: "Sign in now", run: () => void (fixed += 1) });
      m.actions.provide({
        id: "refused.command",
        title: "Refused",
        slash: ["refused"],
        run: () => ({ ok: false, reason: "no provider is connected", fix: "fix.it" }),
      });
      await m.view.user.keyboard("/refused now{Enter}");
      // Well past the time a plain notice stays.
      // test-lint-allow no-real-sleep: the notice must outlast its 1 ms timer, and staying gives no event
      await new Promise((done) => setTimeout(done, 100));
      await m.view.user.keyboard("");
      expect(m.view.frame()).toContain("no provider is connected");
      await m.view.user.press(m.view.getByText(/Sign in now/u));
      expect(fixed).toBe(1);
      expect(m.view.frame()).not.toContain("no provider is connected");
    } finally {
      await m.view.unmount();
    }
  });
});
