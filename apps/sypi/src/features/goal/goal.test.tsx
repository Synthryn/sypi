import { setTimeout as tick } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GoalControl, GoalView, RuntimeControl } from "../../runtime/control.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { goalFeature } from "./index.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const paused: GoalView = {
  objective: "Migrate the billing service",
  status: "paused",
  step: 2,
  total: 4,
  note: "Schema moved",
};

function fakeGoal(initial: GoalView | undefined) {
  let current = initial;
  const listeners = new Set<() => void>();
  const goal = {
    state: vi.fn<() => Promise<GoalView | undefined>>(() => Promise.resolve(current)),
    onChanged: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start: vi.fn<(objective: string) => Promise<{ ok: true }>>((objective) => {
      current = { objective, status: "active", step: 0 };
      return Promise.resolve({ ok: true as const });
    }),
    resume: vi.fn<() => Promise<{ ok: true }>>(() => {
      current = current === undefined ? undefined : { ...current, status: "active" };
      return Promise.resolve({ ok: true as const });
    }),
    stop: vi.fn<() => Promise<{ ok: true }>>(() => Promise.resolve({ ok: true as const })),
  } satisfies GoalControl;
  return goal;
}

async function mount(
  control: RuntimeControl,
  settings: Record<string, Record<string, unknown>> = {},
) {
  const m = await mountFeature(goalFeature({ control }), ["sidebar.right"], {
    settings,
    before: ({ slots }) => slots.declare("sidebar.right", () => <></>),
  });
  mounted = m;
  await tick(0);
  await m.settle();
  return m;
}

const send = async (m: Awaited<ReturnType<typeof mount>>) => {
  await m.view.user.press(m.view.getByRole("button", { name: /Resume/u }));
  await tick(0);
  await m.settle();
};

const control = (goal: GoalControl | undefined): RuntimeControl =>
  ({ goal }) as unknown as RuntimeControl;

describe("goal card", () => {
  it("shows objective, status and progress, and resumes a paused goal through the runtime", async () => {
    const goal = fakeGoal(paused);
    const m = await mount(control(goal));
    const frame = m.view.frame();
    expect(frame).toContain("Migrate the billing service");
    expect(frame).toContain("Paused");
    expect(frame).toContain("2/4 steps");
    expect(frame).toContain("Schema moved");
    await send(m);
    expect(goal.resume).toHaveBeenCalledTimes(1);
    expect(m.view.frame()).toContain("Active");
    expect(m.view.frame()).not.toContain("Resume");
    expect(m.view.frame()).toContain("Pause");
  });

  it("/goal starts, resumes and stops through the runtime and reports a missing goal", async () => {
    const goal = fakeGoal(undefined);
    const m = await mount(control(goal));
    expect(m.view.frame()).not.toContain("Goal");
    expect(await m.actions.run("goal.run", "")).toMatchObject({ ok: false });
    await m.actions.run("goal.run", "Ship the release");
    await m.settle();
    expect(goal.start).toHaveBeenCalledWith("Ship the release");
    expect(m.view.frame()).toContain("Ship the release");
    await m.actions.run("goal.run", "stop");
    await m.actions.run("goal.run", "resume");
    expect(goal.stop).toHaveBeenCalledTimes(1);
    expect(goal.resume).toHaveBeenCalledTimes(1);
  });

  it("has neither card nor /goal without the goal capability", async () => {
    const m = await mount(control(undefined));
    expect(m.view.frame()).not.toContain("Goal");
    expect(m.actions.list().some((action) => action.id === "goal.run")).toBe(false);
  });

  it("labels, glyphs and visibility come from settings", async () => {
    const m = await mount(control(fakeGoal(paused)), {
      goal: { title: "Mission", labelPaused: "On hold", resumeLabel: "Go", glyphPaused: "P" },
    });
    expect(m.view.frame()).toContain("P Mission On hold");
    expect(m.view.frame()).toContain("Go");
    m.config.set(configWith({ goal: { enabled: false } }));
    await m.settle();
    expect(m.view.frame()).not.toContain("Mission");
  });
});
