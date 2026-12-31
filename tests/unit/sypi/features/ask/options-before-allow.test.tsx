import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cellAt } from "../testing.tsx";
import { mount } from "./harness.tsx";

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

const words = (name: string, count: number): string[] =>
  Array.from({ length: count }, (_, at) => `${name}${String(at + 1).padStart(2, "0")}`);
const MEANS = words("means", 14);
const GUARDED = { ask: { permissionGuardMillis: 1000 } };

/** SyPi's own question about secret files, with a longer word on what "Always" allows. */
const SECRET = {
  mode: "single" as const,
  question: "Open a secret file?\nThe agent wants to open .env, which may hold secrets.",
  options: [
    { label: "Yes", description: "This once" },
    { label: "No", description: "Refuse this call" },
    { label: "Always", description: MEANS.join(" ") },
    { label: "Never", description: "Refuse secret files from now on" },
  ],
  recommended: [],
  origin: { id: "files", origin: "SyPi" },
  callId: "dialog-1",
};

describe.each([
  { mode: "full", columns: 40, rows: 12 },
  { mode: "full", columns: 40, rows: 20 },
  { mode: "full", columns: 80, rows: 10 },
  { mode: "full", columns: 80, rows: 24 },
  { mode: "minimal", columns: 40, rows: 16 },
  { mode: "minimal", columns: 80, rows: 24 },
])("a choice that allows something, in $mode at $columns x $rows", ({ mode, columns, rows }) => {
  it.each([
    ["shown", {}],
    ["set to be left out", { showDescriptions: false }],
  ])("is sent only after what it means was read, descriptions %s", async (_, ask) => {
    const t = await mount({ ask: { ...GUARDED.ask, ...ask }, ui: { mode } }, { columns, rows });
    try {
      await t.ask("q1", SECRET);
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      const seen = new Set<string>();
      const look = (): void => {
        const frame = t.view.frame();
        for (const word of [...MEANS, "This once"]) if (frame.includes(word)) seen.add(word);
      };
      look();
      // The arrows bring "Never", the last one, into view: that reads nothing in between.
      await t.keys("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}");
      for (let press = 0; press < 60 && t.control.answers.length === 0; press++) {
        await vi.advanceTimersByTimeAsync(1000);
        await t.settle();
        look();
        await t.keys("{Enter}");
      }
      expect(t.control.answers).toEqual([["q1", { selected: ["Always"], text: "" }]]);
      expect([...MEANS, "This once"].filter((word) => !seen.has(word))).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("the last words of a request", () => {
  it("brought in by the wheel, are not allowed by a press already on its way", async () => {
    const t = await mount(GUARDED, { columns: 40, rows: 24 });
    try {
      const all = words("word", 90);
      await t.ask("q1", {
        mode: "single",
        question: all.join(" "),
        options: [
          { label: "Deny", description: null },
          { label: "Allow", description: null },
        ],
        recommended: ["Deny"],
        origin: { id: "sypi-goal", origin: "registry.example/goal" },
      });
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      const button = t.view.getByRole("button", { name: /Show rest/u });
      for (let notch = 0; notch < 40; notch++)
        await t.view.user.scroll(cellAt(button.column ?? 0, (button.row ?? 0) - 5), 1);
      await t.settle();
      expect(t.view.frame()).toContain("word90");
      await t.view.user.press(cellAt(button.column ?? 0, button.row ?? 0));
      expect(t.control.answers).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      await t.settle();
      await t.view.user.press(t.view.getByRole("button", { name: /Allow/u }));
      await t.settle();
      expect(t.control.answers).toHaveLength(1);
    } finally {
      await t.view.unmount();
    }
  });
});
