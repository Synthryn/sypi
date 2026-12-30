import { expect, it } from "vitest";
import { COMMAND, mount } from "./harness.tsx";

/** How many numbered words of the command the card shows. */
const shown = (frame: string): number => new Set(frame.match(/word\d+/gu)).size;

it.each([{}, { ui: { mode: "full" } }])(
  'gives a long command half the window once "Show all" opened it (%o)',
  async (config) => {
    const t = await mount(config, 60, 80);
    try {
      const words = Array.from({ length: 400 }, (_, at) => `word${at}`).join(" ");
      await t.ask("a1", { ...COMMAND, arguments: `command: echo ${words}\ndirectory: /w` });
      expect(shown(t.view.frame())).toBeLessThan(120);
      await t.view.user.press(t.view.getByRole("button", { name: "Show all" }));
      await t.refresh();
      const rows = t.view
        .frame()
        .split("\n")
        .filter((line) => /word\d/u.test(line)).length;
      // Half of 60 rows, less the card's title, answers and frame.
      expect(rows).toBeGreaterThanOrEqual(20);
      expect(t.view.frame()).toContain("Allow once");
    } finally {
      await t.view.unmount();
    }
  },
);
