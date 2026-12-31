import { describe, expect, it, vi } from "vitest";
import { CHECKS, NAME, PACKAGE_MANAGER, mount } from "./harness.tsx";
import { configWith } from "../testing.tsx";
import { announced } from "../../../../../apps/sypi/src/features/linear/announce.ts";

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
      // The card reads top to bottom: title, question, key hints, then Skip and Submit side by side.
      const rowOf = (text: string): number =>
        frame.split("\n").findIndex((row) => row.includes(text));
      expect(rowOf("Question")).toBeGreaterThanOrEqual(0);
      expect(rowOf("Question")).toBeLessThan(rowOf("Which package"));
      expect(rowOf("Which package")).toBeLessThan(rowOf("Enter"));
      expect(rowOf("Enter")).toBeLessThan(rowOf("Submit"));
      expect(rowOf("Skip")).toBe(rowOf("Submit"));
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
      await t.view.user.press(t.view.getByRole("button", { name: "Submit" }));
      await t.view.user.press(t.view.getByRole("button", { name: "Skip" }));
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
      await t.view.user.press(t.view.getByRole("button", { name: "Submit" }));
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
      await t.view.user.press(t.view.getByRole("button", { name: "Submit" }));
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

  it("stops the countdown at the first key on the card and says so", async () => {
    const t = await mount();
    try {
      await t.ask("q1", PACKAGE_MANAGER, Date.now() + 90_000);
      await t.keys("{ArrowDown}{ArrowDown}");
      expect(t.control.held).toEqual(["q1"]);
      expect(t.view.frame()).toContain("No time limit now");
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
      expect(t.view.frame()).toContain("Which package manager");
      expect(t.view.frame()).not.toContain("Esc");
      expect(t.view.frame()).not.toContain("Answers itself");
    } finally {
      await t.view.unmount();
    }
  });

  it("shows a host request as a permission card whose package comes from the origin, not the words", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const t = await mount({ ask: { permissionGuardMillis: 1000 } });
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
      // Words that fit give back the row the "More below" cue would take.
      expect(frame).not.toContain("More below");
      const rows = frame.split("\n");
      const words = rows.findIndex((row) => row.includes("Allow another-package"));
      expect(rows.findIndex((row) => /Deny.*Allow/u.test(row)) - words).toBe(3);
      // Typing for the composer right as the card appears answers nothing.
      await t.keys("x{Enter}");
      expect(t.control.answers).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      await t.view.user.press(t.view.getByRole("button", { name: /Allow/u }));
      await t.settle();
      expect(t.control.answers).toEqual([["q1", { selected: ["Allow"], text: "" }]]);
    } finally {
      await t.view.unmount();
      vi.useRealTimers();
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
      expect(frame).toContain("Show rest");
      expect(frame).not.toContain("detail-line-79");
      expect(frame).toContain("More below");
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

describe("question card and a screen reader", () => {
  it("names the highlighted choice on the element that holds the keys", async () => {
    const t = await mount();
    try {
      await t.ask("q1", PACKAGE_MANAGER);
      const list = { name: PACKAGE_MANAGER.question };
      expect(t.view.getByRole("listbox", { ...list, activeDescendant: /^pnpm/u })).toBeDefined();
      await t.keys("{ArrowDown}");
      expect(t.view.getByRole("listbox", { ...list, activeDescendant: /^npm/u })).toBeDefined();
      expect(
        t.view.getByRole("option", { name: /^npm/u, posInSet: 2, setSize: 3, selected: true }),
      ).toBeDefined();
    } finally {
      await t.view.unmount();
    }
  });

  it("confirms a number key in linear mode, and only there", async () => {
    for (const [linear, said] of [
      [true, "3, Tests: ticked."],
      [false, undefined],
    ] as const) {
      announced.set(undefined);
      const t = await mount({ appearance: { linear } });
      try {
        await t.ask("q2", CHECKS);
        await t.keys("3");
        expect(announced.get()?.text).toBe(said);
      } finally {
        await t.view.unmount();
      }
    }
  });
});
