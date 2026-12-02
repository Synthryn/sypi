import { afterEach, expect, it, vi } from "vitest";
import type * as Present from "../../../../../apps/sypi/src/features/session-replay/present.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { mountReplay, reply, tool, user, type MountedReplay } from "./harness.tsx";

const drawn = vi.hoisted(() => ({ rows: 0 }));
// `titleOf` runs once per event row drawn: a counter of rows rendered.
vi.mock("../../../../../apps/sypi/src/features/session-replay/present.ts", async (original) => {
  const present = await original<typeof Present>();
  return {
    ...present,
    titleOf: (...args: Parameters<typeof present.titleOf>) => {
      drawn.rows++;
      return present.titleOf(...args);
    },
  };
});

/** Sixty turns of a request, a reply and a tool call: more steps than the window holds. */
const long = (): UiEvent[] => [
  { sessionId: "s1", seq: 1, type: "session.opened", title: "long" },
  ...Array.from({ length: 60 }, (_, n) => [
    ...user(`u${n}`, `request ${n}`),
    ...reply(`a${n}`, `answer ${n}`),
    ...tool(`a${n}`, `r${n}`, "read", { path: `src/f${n}.ts` }, 10),
  ]).flat(),
];

let mounted: MountedReplay | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

it("redraws only the rows that changed when the selection steps", async () => {
  mounted = await mountReplay(long(), { rows: 40 });
  await mounted.open();
  await mounted.keys("{Home}");
  const listed = drawn.rows;
  drawn.rows = 0;
  await mounted.keys("{ArrowRight}{ArrowRight}");
  expect(mounted.flat()).toContain("3 of 180");
  expect(listed).toBeGreaterThan(20);
  // A step draws the row losing the selection, the one gaining it and the detail, never the rest of the window.
  expect(drawn.rows).toBeLessThanOrEqual(12);
});
