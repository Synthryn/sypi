import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, rowWith, toggle, unmountCards } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

afterEach(async () => {
  vi.useRealTimers();
  await unmountCards();
});

describe("tool card motion", () => {
  const read = [
    {
      id: "c1",
      name: "read",
      input: JSON.stringify({ path: "src/app.ts" }),
      output: "export const greeting = 'hi';\n",
      ok: true,
    },
  ];

  it("turns the marker and grows the body, and lands open", async () => {
    // The animation clock moves only when the test moves it, so the half-way frame stays put.
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const m = await mount(read, {
        progress: { cardMotion: true },
        tools: { collapsedRead: true },
      });
      await toggle(m, /read/u);
      await eventually(async () => {
        await m.settle();
        expect(rowWith(m.view.frame(), "read")).toContain("\u25e2");
      });
      now = 10_000;
      await eventually(async () => {
        await m.settle();
        expect(rowWith(m.view.frame(), "read")).toContain("\u25be");
      });
      expect(m.view.frame()).toContain("greeting");
    } finally {
      clock.mockRestore();
    }
  });

  it("is instant with reduced motion", async () => {
    const m = await mount(read, {
      progress: { cardMotion: true, reduceMotion: true },
      tools: { collapsedRead: true },
    });
    await toggle(m, /read/u);
    expect(rowWith(m.view.frame(), "read")).toContain("\u25be");
    expect(m.view.frame()).toContain("greeting");
    await toggle(m, /read/u);
    expect(m.view.frame()).not.toContain("greeting");
  });
});
