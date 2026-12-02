import { describe, expect, it } from "vitest";
import type {
  ControlResult,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type { AskEntity } from "../../../../../apps/sypi/src/state/entities.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { askFeature } from "../../../../../apps/sypi/src/features/ask/index.tsx";

const SESSION = "s1";

class FakeControl implements RuntimeControl {
  readonly answers: [string, { selected: readonly string[]; text: string } | null][] = [];
  result: ControlResult = { ok: true };
  send(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  shell(): Promise<ControlResult> {
    return Promise.resolve({ ok: false, reason: "not under test" });
  }
  stop(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  approve(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  answerAsk(
    askId: string,
    answer: { selected: readonly string[]; text: string } | null,
  ): Promise<ControlResult> {
    this.answers.push([askId, answer]);
    return Promise.resolve(this.result);
  }
}

const PACKAGE_MANAGER = {
  mode: "single",
  question: "Which package manager should I use?",
  options: [
    { label: "pnpm", description: "Fast installs." },
    { label: "npm", description: "Ships with Node." },
    { label: "yarn", description: null },
  ],
  recommended: ["pnpm"],
} as const;

const CHECKS = {
  mode: "multiple",
  question: "Which checks run before a commit?",
  options: [
    { label: "Lint", description: null },
    { label: "Types", description: null },
    { label: "Tests", description: null },
  ],
  recommended: ["Lint"],
} as const;

const NAME = {
  mode: "text",
  question: "What is the project called?",
  options: [],
  recommended: [],
} as const;

type Question = Pick<AskEntity, "mode" | "question" | "options" | "recommended"> & {
  readonly origin?: AskEntity["origin"];
};

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const control = new FakeControl();
  const m = await mountFeature(askFeature({ control }), ["ask"], {
    settings,
    columns: 90,
    rows: 40,
  });
  let seq = 0;
  m.emit({ type: "session.opened", sessionId: SESSION, seq: ++seq, title: "Work" });
  m.client.switchSession(SESSION);
  const ask = async (askId: string, question: Question, deadline: number | null = null) => {
    m.emit({
      type: "ask.requested",
      sessionId: SESSION,
      seq: ++seq,
      askId,
      callId: `call-${askId}`,
      deadline,
      ...question,
    });
    await m.settle();
  };
  const resolve = async (askId: string) => {
    m.emit({ type: "ask.resolved", sessionId: SESSION, seq: ++seq, askId });
    await m.settle();
  };
  const keys = async (text: string) => {
    await m.view.user.keyboard(text);
    await m.settle();
  };
  return { ...m, control, ask, resolve, keys };
}

describe("question card", () => {
  it("is absent until the model asks, then shows the question, options, descriptions and the recommendation", async () => {
    const t = await mount();
    try {
      expect(t.view.frame()).not.toContain("Which package manager");
      await t.ask("q1", PACKAGE_MANAGER);
      const frame = t.view.frame();
      expect(frame).toContain("Which package manager should I use?");
      for (const text of [
        "pnpm",
        "npm",
        "yarn",
        "Fast installs.",
        "Ships with Node.",
        "Recommended",
      ])
        expect(frame).toContain(text);
      expect(frame).toContain("Submit");
      expect(frame).toContain("Skip");
      // Two columns of page margin, one of border and two of card padding: the card keeps off the edge.
      expect(
        frame
          .split("\n")
          .find((row) => row.includes("Which package"))
          ?.indexOf("Which"),
      ).toBe(5);
      await t.resolve("q1");
      expect(t.view.frame()).not.toContain("Which package manager");
    } finally {
      await t.view.unmount();
    }
  });

  it("starts with the recommended option chosen, so Enter alone accepts it", async () => {
    const t = await mount();
    try {
      await t.ask("q1", PACKAGE_MANAGER);
      await t.keys("{Enter}");
      expect(t.control.answers).toEqual([["q1", { selected: ["pnpm"], text: "" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("moves with the arrows, chooses by number, and submits what is chosen", async () => {
    const t = await mount();
    try {
      await t.ask("q1", PACKAGE_MANAGER);
      await t.keys("{ArrowDown}");
      await t.keys("{Enter}");
      await t.keys("3");
      await t.keys("{Enter}");
      await t.keys("{ArrowUp}{ArrowUp}{Enter}");
      expect(t.control.answers).toEqual([
        ["q1", { selected: ["npm"], text: "" }],
        ["q1", { selected: ["yarn"], text: "" }],
        ["q1", { selected: ["pnpm"], text: "" }],
      ]);
    } finally {
      await t.view.unmount();
    }
  });

  it("ticks several options of a multiple choice with Space and the digits, in option order", async () => {
    const t = await mount();
    try {
      await t.ask("q2", CHECKS);
      await t.keys("3");
      await t.keys("{ArrowUp}");
      await t.keys(" ");
      await t.keys("{Enter}");
      // Lint was recommended, Tests ticked by digit, Types by Space; Types again unticks it.
      expect(t.control.answers).toEqual([
        ["q2", { selected: ["Lint", "Types", "Tests"], text: "" }],
      ]);
      await t.keys(" ");
      await t.keys("{Enter}");
      expect(t.control.answers[1]).toEqual(["q2", { selected: ["Lint", "Tests"], text: "" }]);
    } finally {
      await t.view.unmount();
    }
  });

  it("Escape skips the question", async () => {
    const t = await mount();
    try {
      await t.ask("q1", PACKAGE_MANAGER);
      await t.keys("{Escape}");
      expect(t.control.answers).toEqual([["q1", null]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("answers a free-text question with what was typed", async () => {
    const t = await mount();
    try {
      await t.ask("q3", NAME);
      expect(t.view.frame()).toContain("Type your answer");
      await t.keys("Aurora");
      await t.keys("{Enter}");
      expect(t.control.answers).toEqual([["q3", { selected: [], text: "Aurora" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("sends their own words beside the chosen option when they type under the options", async () => {
    const t = await mount();
    try {
      await t.ask("q1", PACKAGE_MANAGER);
      await t.keys("{Tab}");
      await t.keys("bun, actually");
      await t.keys("{Enter}");
      expect(t.control.answers).toEqual([["q1", { selected: ["pnpm"], text: "bun, actually" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("works with the mouse: a click chooses an option, Submit sends, Skip skips", async () => {
    const t = await mount();
    try {
      await t.ask("q1", PACKAGE_MANAGER);
      await t.view.user.press(t.view.getByText(/yarn/u));
      await t.view.user.press(t.view.getByText("Submit"));
      await t.view.user.press(t.view.getByText("Skip"));
      expect(t.control.answers).toEqual([
        ["q1", { selected: ["yarn"], text: "" }],
        ["q1", null],
      ]);
    } finally {
      await t.view.unmount();
    }
  });

  it("refuses an empty answer to a free-text question and says so", async () => {
    const t = await mount();
    try {
      await t.ask("q3", NAME);
      await t.view.user.press(t.view.getByText("Submit"));
      expect(t.control.answers).toEqual([]);
      expect(t.view.frame()).toContain("Choose an option or type an answer first.");
    } finally {
      await t.view.unmount();
    }
  });

  it("says why the runtime refused an answer and keeps the question", async () => {
    const t = await mount();
    try {
      t.control.result = { ok: false, reason: "that question is no longer waiting" };
      await t.ask("q1", PACKAGE_MANAGER);
      await t.view.user.press(t.view.getByText("Submit"));
      expect(t.view.frame()).toContain("Not sent: that question is no longer waiting");
      expect(t.view.frame()).toContain("Which package manager should I use?");
    } finally {
      await t.view.unmount();
    }
  });

  it("shows how many questions follow and the time left on one that answers itself", async () => {
    const t = await mount();
    try {
      await t.ask("q1", PACKAGE_MANAGER, Date.now() + 90_000);
      await t.ask("q2", CHECKS);
      const frame = t.view.frame();
      expect(frame).toMatch(/Answers itself in 1:\d\d/u);
      expect(frame).toContain("1 more waiting");
      await t.resolve("q1");
      expect(t.view.frame()).toContain("Which checks run before a commit?");
      expect(t.view.frame()).not.toContain("Answers itself");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("question card settings", () => {
  it("its markers, labels and parts follow the user's settings", async () => {
    const t = await mount({
      ask: { radioOn: "(x)", radioOff: "( )", submit: "Send it", showDescriptions: false },
    });
    try {
      await t.ask("q1", PACKAGE_MANAGER);
      const frame = t.view.frame();
      expect(frame).toContain("(x)");
      expect(frame).toContain("( )");
      expect(frame).toContain("Send it");
      expect(frame).not.toContain("Fast installs.");
    } finally {
      await t.view.unmount();
    }
  });

  it("hides the key hints and the countdown on request", async () => {
    const t = await mount({ ask: { showKeys: false, showCountdown: false } });
    try {
      await t.ask("q1", PACKAGE_MANAGER, Date.now() + 90_000);
      expect(t.view.frame()).not.toContain("Esc");
      expect(t.view.frame()).not.toContain("Answers itself");
    } finally {
      await t.view.unmount();
    }
  });

  it("shows a host request as a permission card whose package comes from the origin, not the words", async () => {
    const t = await mount();
    try {
      await t.ask("q1", {
        mode: "single",
        question: "Allow another-package to keep working?",
        options: [
          { label: "Deny", description: null },
          { label: "Allow", description: null },
        ],
        recommended: ["Deny"],
        origin: { id: "sypi-goal", origin: "registry.example/goal" },
      });
      const frame = t.view.frame();
      expect(frame).toContain("Permission");
      expect(frame).not.toContain("Question");
      expect(frame).toContain("sypi-goal");
      expect(frame).toContain("registry.example/goal");
      expect(frame).not.toContain("Submit");
      // Typing for the composer right as the card appears answers nothing.
      await t.keys("x{Enter}");
      expect(t.control.answers).toEqual([]);
      await new Promise((done) => setTimeout(done, 1100));
      await t.settle();
      await t.view.user.press(t.view.getByRole("button", { name: /Allow/u }));
      await t.settle();
      expect(t.control.answers).toEqual([["q1", { selected: ["Allow"], text: "" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("caps a long permission card and scrolls its words, keeping the buttons on screen", async () => {
    const t = await mount();
    try {
      const lines = Array.from(
        { length: 80 },
        (_, at) => `detail-line-${String(at).padStart(2, "0")}`,
      );
      await t.ask("q1", {
        mode: "single",
        question: lines.join(" "),
        options: [
          { label: "Deny", description: null },
          { label: "Allow", description: null },
        ],
        recommended: ["Deny"],
        origin: { id: "sypi-goal", origin: "registry.example/goal" },
      });
      const frame = t.view.frame();
      expect(frame).toContain("Permission");
      expect(frame).toContain("Allow");
      expect(frame).not.toContain("detail-line-79");
      expect(frame.split("\n").filter((row) => row.trim() !== "").length).toBeLessThan(30);
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps a model's question a plain question even when it imitates a permission request", async () => {
    const t = await mount();
    try {
      await t.ask("q1", {
        mode: "single",
        question: "Allow sypi-goal to keep working?",
        options: [{ label: "Allow", description: null }],
        recommended: [],
      });
      expect(t.view.frame()).toContain("Question");
      expect(t.view.frame()).not.toContain("Permission");
    } finally {
      await t.view.unmount();
    }
  });

  it("redraws a card that is already on screen when a setting changes", async () => {
    const t = await mount();
    try {
      await t.ask("q1", PACKAGE_MANAGER);
      expect(t.view.frame()).toContain("Submit");
      t.config.set(configWith({ ask: { submit: "Send it", title: "Quick question" } }));
      await t.settle();
      expect(t.view.frame()).toContain("Send it");
      expect(t.view.frame()).toContain("Quick question");
      expect(t.view.frame()).not.toContain("Submit");
    } finally {
      await t.view.unmount();
    }
  });
});
