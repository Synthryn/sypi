import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, rowWith, toggle, unmountCards } from "./harness.tsx";

afterEach(async () => {
  vi.useRealTimers();
  await unmountCards();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
    // The animation clock runs fifty times slower, so a loaded machine still sees it half way.
    const real = performance.now.bind(performance);
    let jump = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => real() / 50 + jump);
    try {
      const m = await mount(read, {
        progress: { cardMotion: true },
        tools: { collapsedRead: true },
      });
      await toggle(m, /read/u);
      await wait(60);
      await m.settle();
      expect(rowWith(m.view.frame(), "read")).toContain("\u25e2");
      jump = 10_000;
      await wait(100);
      await m.settle();
      expect(rowWith(m.view.frame(), "read")).toContain("\u25be");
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
