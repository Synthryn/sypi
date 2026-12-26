import { afterEach, expect, it } from "vitest";
import { cpuMs } from "../../testing/cpu-time.ts";
import { FakeLibrary, fixture, mountLibrary, unmountLibraries } from "./harness.tsx";

afterEach(unmountLibraries);

/** CPU time to open the library and the median of 30 steps down, over `count` sessions. */
async function timings(count: number): Promise<{ open: number; step: number }> {
  const m = await mountLibrary(new FakeLibrary(fixture(count)));
  const started = cpuMs();
  await m.open();
  const open = cpuMs() - started;
  const steps: number[] = [];
  for (let step = 0; step < 30; step++) {
    const before = cpuMs();
    await m.keys("{ArrowDown}");
    steps.push(cpuMs() - before);
  }
  expect(
    m.rows().some((row) => row.includes(`Session ${String(count - 30).padStart(3, "0")}`)),
  ).toBe(true);
  await unmountLibraries();
  return { open, step: steps.toSorted((a, b) => a - b)[15] as number };
}

it("opens and moves through 300 sessions about as fast as through 40", async () => {
  await timings(40); // the first run pays for compilation
  const small = await timings(40);
  const large = await timings(300);
  // A ratio, not ms: 7.5 times the sessions must cost well under 7.5 times as much.
  expect(large.open).toBeLessThan(small.open * 6);
  expect(large.step).toBeLessThan(small.step * 4);
});
