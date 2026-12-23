import { afterEach, expect, it } from "vitest";
import { mountLibrary, unmountLibraries } from "./harness.tsx";

afterEach(unmountLibraries);

it("opens and moves through 300 sessions in under 100 ms a step", async () => {
  const m = await mountLibrary();
  const started = performance.now();
  await m.open();
  const steps = [performance.now() - started];
  for (let step = 0; step < 30; step++) {
    const before = performance.now();
    await m.keys("{ArrowDown}");
    steps.push(performance.now() - before);
  }
  expect(m.rows().some((row) => row.includes("Session 270"))).toBe(true);
  // oxlint-disable-next-line test-quality/no-wall-clock-assertion -- latency benchmark: .perf files run only by hand, never in CI
  expect(Math.max(...steps)).toBeLessThan(100);
});
