import { afterEach, expect, it } from "vitest";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { mountReplay, reply, tool, user, type MountedReplay } from "./harness.tsx";
import { timelineOf } from "../../../../../apps/sypi/src/features/session-replay/model.ts";

let mounted: MountedReplay | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

/** 2,500 turns of a request, a reply and two tool calls: 10,000 steps. */
const long = (): UiEvent[] => {
  const events: UiEvent[] = [{ sessionId: "s1", seq: 1, type: "session.opened", title: "long" }];
  for (let n = 0; n < 2500; n++) {
    events.push(
      ...user(`u${n}`, `request ${n}`),
      ...reply(`a${n}`, `answer ${n}`),
      ...tool(`a${n}`, `r${n}`, "read", { path: `src/f${n % 40}.ts` }, 10 + (n % 90)),
      ...tool(
        `a${n}`,
        `e${n}`,
        "edit",
        { path: `src/f${n % 40}.ts`, oldText: "a", newText: "b" },
        5,
      ),
    );
  }
  return events;
};

it("builds, opens and steps through 10,000 events within the budget", async () => {
  mounted = await mountReplay(long(), { rows: 40 });
  const { entities } = mounted.client.get();
  const built = performance.now();
  expect(timelineOf(entities, "s1")).toHaveLength(10_000);
  // oxlint-disable-next-line test-quality/no-wall-clock-assertion -- latency benchmark: .perf files run only by hand, never in CI
  expect(performance.now() - built).toBeLessThan(150);

  const started = performance.now();
  await mounted.open();
  const opened = performance.now() - started;
  expect(mounted.flat()).toContain("10000 of 10000");
  // oxlint-disable-next-line test-quality/no-wall-clock-assertion -- latency benchmark: .perf files run only by hand, never in CI
  expect(opened).toBeLessThan(400);

  const steps: number[] = [];
  await mounted.keys("{Home}");
  for (let step = 0; step < 20; step++) {
    const before = performance.now();
    await mounted.keys("{ArrowRight}");
    steps.push(performance.now() - before);
  }
  expect(mounted.flat()).toContain("21 of 10000");
  // The first steps pay for warming up; a typical step is a few dozen milliseconds.
  // oxlint-disable-next-line test-quality/no-wall-clock-assertion -- latency benchmark: .perf files run only by hand, never in CI
  expect(steps.toSorted((a, b) => a - b)[10]).toBeLessThan(80);
  // oxlint-disable-next-line test-quality/no-wall-clock-assertion -- latency benchmark: .perf files run only by hand, never in CI
  expect(Math.max(...steps)).toBeLessThan(250);

  const jump = performance.now();
  await mounted.keys("{End}");
  expect(mounted.flat()).toContain("10000 of 10000");
  // oxlint-disable-next-line test-quality/no-wall-clock-assertion -- latency benchmark: .perf files run only by hand, never in CI
  expect(performance.now() - jump).toBeLessThan(200);
});
