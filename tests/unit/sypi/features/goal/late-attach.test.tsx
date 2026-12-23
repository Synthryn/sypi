import { setTimeout as tick } from "node:timers/promises";
import { eventually } from "../../../../helpers/eventually.ts";
import { afterEach, describe, expect, it } from "vitest";
import type { GoalControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { lateRuntime } from "../../testing/late-session.ts";
import { mountFeature } from "../testing.tsx";
import { goalFeature } from "../../../../../apps/sypi/src/features/goal/index.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const GOAL: GoalControl = {
  state: () =>
    Promise.resolve({
      objective: "Migrate billing",
      status: "active",
      step: 1,
      tokensUsed: 0,
      elapsedSeconds: 0,
    }),
  onChanged: () => () => undefined,
  start: () => Promise.resolve({ ok: true }),
  resume: () => Promise.resolve({ ok: true }),
  pause: () => Promise.resolve({ ok: true }),
  complete: () => Promise.resolve({ ok: true }),
  drop: () => Promise.resolve({ ok: true }),
};

describe("features that read a runtime capability when they install", () => {
  it("shows the goal card for a goal package that only the late-attached runtime has", async () => {
    const t = lateRuntime("/w", { goal: GOAL });
    mounted = await mountFeature(goalFeature({ control: t.switched.control }), ["sidebar.right"], {
      before: ({ slots }) => slots.declare("sidebar.right", () => <></>),
    });
    await tick(0);
    await mounted.settle();
    expect(mounted.view.frame()).not.toContain("Migrate billing");
    await t.attach();
    await eventually(async () => {
      await mounted?.settle();
      expect(mounted?.view.frame()).toContain("Migrate billing");
    });
  });
});
