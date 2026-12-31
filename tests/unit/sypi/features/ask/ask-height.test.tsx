import { describe, expect, it } from "vitest";
import type {
  ControlResult,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { askFeature } from "../../../../../apps/sypi/src/features/ask/index.tsx";

const control: RuntimeControl = {
  send: () => Promise.resolve({ ok: true }),
  shell: () => Promise.resolve({ ok: false, reason: "not under test" }),
  stop: () => Promise.resolve({ ok: true }),
  approve: () => Promise.resolve({ ok: true }),
  answerAsk: (): Promise<ControlResult> => Promise.resolve({ ok: true }),
};

const OPTIONS = Array.from({ length: 14 }, (_, at) => ({
  label: `Choice ${String(at + 1).padStart(2, "0")}`,
  description: null,
}));

async function mount(settings: Record<string, Record<string, unknown>> = {}, options = OPTIONS) {
  const m = await mountFeature(askFeature({ control }), ["ask", "composer"], {
    // No press guard: these are about the card once it may be answered.
    settings: { ...settings, ask: { permissionGuardMillis: 0, ...settings["ask"] } },
    columns: 80,
    rows: 24,
    before: ({ slots }) => slots.declare("composer", () => <span>COMPOSER-BOX</span>),
  });
  m.emit({ type: "session.opened", sessionId: "s1", seq: 1, title: "Work" });
  m.client.switchSession("s1");
  m.emit({
    type: "ask.requested",
    sessionId: "s1",
    seq: 2,
    askId: "q1",
    callId: "call-q1",
    deadline: null,
    mode: "single",
    question: "Which of these should I use?",
    options,
    recommended: [],
  });
  await m.settle();
  return m;
}

const shown = (frame: string): number =>
  frame.split("\n").filter((l) => /Choice \d\d/u.test(l)).length;

describe("composer while a question waits", () => {
  it("steps aside for the card and returns when the question is gone", async () => {
    const m = await mount();
    try {
      expect(m.view.frame()).not.toContain("COMPOSER-BOX");
      m.emit({ type: "ask.resolved", sessionId: "s1", seq: 3, askId: "q1" });
      await m.settle();
      expect(m.view.frame()).toContain("COMPOSER-BOX");
    } finally {
      await m.view.unmount();
    }
  });

  it("stays when the setting is off, and follows the setting live", async () => {
    const m = await mount({ ask: { hideComposer: false } });
    try {
      expect(m.view.frame()).toContain("COMPOSER-BOX");
      m.config.set(configWith({ ask: { hideComposer: true, permissionGuardMillis: 0 } }));
      await m.settle();
      expect(m.view.frame()).not.toContain("COMPOSER-BOX");
    } finally {
      await m.view.unmount();
    }
  });
});

describe("question card height", () => {
  it("keeps the question, the key hints and the buttons in view and scrolls the options", async () => {
    const m = await mount();
    try {
      const frame = m.view.frame();
      for (const text of ["Which of these should I use?", "Esc", "Submit", "Skip"])
        expect(frame).toContain(text);
      expect(shown(frame)).toBeGreaterThan(0);
      expect(shown(frame)).toBeLessThan(OPTIONS.length);
      expect(frame.split("\n").length).toBeLessThanOrEqual(24);
    } finally {
      await m.view.unmount();
    }
  });

  it("says more options wait below the scrolled list, and keeps its buttons one row tall on a short window", async () => {
    const m = await mount();
    try {
      const frame = m.view.frame();
      expect(frame).toContain(configWith({}).pluginViews.moreBelow);
      const rows = frame.split("\n");
      const submit = rows.findIndex((line) => line.includes("Submit"));
      // A compact button has no blank row between its label and the card's border below the buttons.
      expect(
        rows
          .slice(submit + 1)
          .filter((line) => line.trim() === "│" || /^│\s*│$/u.test(line.trim())),
      ).toHaveLength(0);
    } finally {
      await m.view.unmount();
    }
  });

  it("shows the last option rather than a line saying that it waits below", async () => {
    const hidden: number[] = [];
    for (let count = 3; count <= OPTIONS.length; count++) {
      const m = await mount({}, OPTIONS.slice(0, count));
      hidden.push(count - shown(m.view.frame()));
      await m.view.unmount();
    }
    expect(hidden[0]).toBe(0);
    expect(hidden.at(-1)).toBeGreaterThan(1);
    expect(hidden).not.toContain(1);
  });

  it("follows the cursor: the last option is on screen after moving down to it", async () => {
    const m = await mount();
    try {
      expect(m.view.frame()).not.toContain("Choice 14");
      await m.view.user.keyboard("{ArrowDown}".repeat(OPTIONS.length - 1));
      await m.settle();
      const frame = m.view.frame();
      expect(frame).toContain("Choice 14");
      expect(frame).toContain("Submit");
    } finally {
      await m.view.unmount();
    }
  });

  it("follows its share-of-screen setting while the app runs", async () => {
    const m = await mount({ ask: { maxHeightPercent: 40, minRows: 6 } });
    try {
      const small = shown(m.view.frame());
      m.config.set(configWith({ ask: { maxHeightPercent: 100, maxRows: 100, minRows: 6 } }));
      await m.settle();
      expect(shown(m.view.frame())).toBeGreaterThan(small);
    } finally {
      await m.view.unmount();
    }
  });
});
