import { setTimeout as tick } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ControlResult,
  GoalControl,
  GoalView,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { goalFeature } from "../../../../../apps/sypi/src/features/goal/index.tsx";
import {
  duration,
  metaText,
  offered,
  spendText,
  tokens,
} from "../../../../../apps/sypi/src/features/goal/model.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

export const paused: GoalView = {
  objective: "Migrate the billing service",
  status: "paused",
  step: 2,
  note: "Schema moved",
  tokensUsed: 48_200,
  tokenBudget: 200_000,
  elapsedSeconds: 754,
};

const ok = { ok: true as const };
const ignore = (): void => undefined;

function fakeGoal(initial: GoalView | undefined) {
  let current = initial;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<GoalView>) => {
    current = current === undefined ? undefined : { ...current, ...patch };
    return Promise.resolve(ok);
  };
  return {
    state: vi.fn<() => Promise<GoalView | undefined>>(() => Promise.resolve(current)),
    onChanged: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start: vi.fn<(text: string) => Promise<ControlResult>>((text) => {
      current = { objective: text, status: "active", step: 0, tokensUsed: 0, elapsedSeconds: 0 };
      return Promise.resolve(ok);
    }),
    resume: vi.fn<() => Promise<ControlResult>>(() => set({ status: "active" })),
    pause: vi.fn<() => Promise<{ ok: true }>>(() => set({ status: "paused" })),
    complete: vi.fn<() => Promise<{ ok: true }>>(() => set({ status: "complete" })),
    drop: vi.fn<() => Promise<{ ok: true }>>(() => {
      current = undefined;
      return Promise.resolve(ok);
    }),
  } satisfies GoalControl;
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

const control = (
  goal: GoalControl | undefined,
  send = vi.fn<(text: string) => Promise<{ ok: true }>>(() => Promise.resolve(ok)),
) => ({ goal, send }) as unknown as RuntimeControl & { send: typeof send };

describe("goal status segment", () => {
  const withSegment = async (settings: Record<string, Record<string, unknown>>) => {
    const m = await mountFeature(
      goalFeature({ control: control(fakeGoal(paused)) }),
      ["statusline"],
      {
        settings: { statusline: { right: "goal" }, ...settings },
      },
    );
    mounted = m;
    statusline.install({ ...m });
    await tick(0);
    await m.settle();
    return m;
  };

  it("is hidden until its setting is on, then shows the status and spend in its format", async () => {
    const off = await withSegment({});
    expect(off.view.frame()).not.toContain("Paused");
    await off.view.unmount();
    const on = await withSegment({ goal: { statusSegment: true } });
    expect(on.view.frame()).toContain("Paused \u00b7 48k of 200k tokens");
    on.config.set(
      configWith({
        statusline: { right: "goal" },
        goal: { statusSegment: true, segmentFormat: "goal {label}" },
      }),
    );
    await on.settle();
    expect(on.view.frame()).toContain("goal Paused");
  });
});

describe("goal card", () => {
  it("shows status, objective, budget with what is left, time, turns and the note", async () => {
    const m = await mount(control(fakeGoal(paused)));
    const frame = m.view.frame();
    expect(frame).toContain("Migrate the billing service");
    expect(frame).toContain("Paused");
    expect(frame).toContain("48k of 200k tokens");
    expect(frame).toContain("152k left");
    expect(frame).toContain("2 turns");
    expect(frame).toContain("12m active");
    expect(frame).toContain("Schema moved");
  });

  it("resumes a paused goal through the runtime and sends the kick-off", async () => {
    const goal = fakeGoal(paused);
    const runtime = control(goal);
    const m = await mount(runtime);
    await m.view.user.press(m.view.getByRole("button", { name: /Resume/u }));
    await tick(0);
    await m.settle();
    expect(goal.resume).toHaveBeenCalledTimes(1);
    expect(runtime.send).toHaveBeenCalledWith("Work on the goal now.");
    expect(m.view.frame()).toContain("Active");
    expect(m.view.frame()).not.toContain("Resume");
    expect(m.view.frame()).toContain("Pause");
  });

  it("pauses and completes from the card's buttons, and offers none once complete", async () => {
    const goal = fakeGoal({ ...paused, status: "active" });
    const m = await mount(control(goal));
    await m.view.user.press(m.view.getByRole("button", { name: /Pause/u }));
    await tick(0);
    expect(goal.pause).toHaveBeenCalledTimes(1);
    await m.view.user.press(m.view.getByRole("button", { name: /Done/u }));
    await tick(0);
    await m.settle();
    expect(goal.complete).toHaveBeenCalledTimes(1);
    expect(m.view.frame()).toContain("Complete");
    expect(m.view.frame()).not.toContain("Pause");
    expect(m.view.frame()).not.toContain("Done");
  });

  it("/goal starts with a kick-off, resumes, pauses, completes, drops and reports a missing goal", async () => {
    const goal = fakeGoal(undefined);
    const runtime = control(goal);
    const m = await mount(runtime);
    expect(m.view.frame()).not.toContain("Goal");
    expect(await m.actions.run("goal.run", "")).toMatchObject({
      ok: true,
      message: expect.stringContaining("/goal <objective>"),
    });
    await m.actions.run("goal.run", "Ship the release --budget 50k");
    await m.settle();
    expect(goal.start).toHaveBeenCalledWith("Ship the release --budget 50k");
    expect(runtime.send).toHaveBeenCalledTimes(1);
    expect(m.view.frame()).toContain("Ship the release");
    await m.actions.run("goal.run", "pause");
    await m.actions.run("goal.run", "resume");
    await m.actions.run("goal.run", "budget 1m");
    expect(goal.start).toHaveBeenLastCalledWith("budget 1m");
    expect(runtime.send).toHaveBeenCalledTimes(2);
    await m.actions.run("goal.run", "complete");
    await m.actions.run("goal.run", "drop");
    expect(
      [goal.pause, goal.resume, goal.complete, goal.drop].map((fn) => fn.mock.calls.length),
    ).toEqual([1, 1, 1, 1]);
    await m.settle();
    expect(m.view.frame()).not.toContain("Ship the release");
  });

  it("keys pause, resume and complete the goal and refuse when that does not apply", async () => {
    const goal = fakeGoal({ ...paused, status: "active" });
    const runtime = control(goal);
    const m = await mount(runtime);
    expect(m.actions.get("goal.toggle")?.keys).toEqual(["alt+shift+g"]);
    expect(m.actions.get("goal.complete")?.keys).toEqual(["alt+shift+d"]);
    expect(await m.actions.run("goal.toggle")).toEqual({ ok: true });
    expect(goal.pause).toHaveBeenCalledTimes(1);
    await m.actions.run("goal.toggle");
    expect(goal.resume).toHaveBeenCalledTimes(1);
    expect(runtime.send).toHaveBeenCalledTimes(1);
    await m.actions.run("goal.complete");
    expect(goal.complete).toHaveBeenCalledTimes(1);
    expect(await m.actions.run("goal.toggle")).toMatchObject({ ok: false });
    expect(await m.actions.run("goal.complete")).toMatchObject({ ok: false });
  });

  it("sends no kick-off before the person answers, then only after Allow", async () => {
    const goal = fakeGoal(paused);
    const gate: { answer: (result: ControlResult) => void } = { answer: ignore };
    goal.start.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          gate.answer = resolve;
        }),
    );
    const runtime = control(goal);
    const m = await mount(runtime);
    const running = m.actions.run("goal.run", "Ship it");
    await tick(20);
    expect(runtime.send).not.toHaveBeenCalled();
    gate.answer({ ok: true, continuation: "armed" });
    await running;
    expect(runtime.send).toHaveBeenCalledWith("Work on the goal now.");
  });

  it("pauses the goal and sends no kick-off when the person denies more turns", async () => {
    const goal = fakeGoal(paused);
    goal.resume.mockImplementationOnce(() => Promise.resolve({ ok: true, continuation: "denied" }));
    const runtime = control(goal);
    const m = await mount(runtime);
    await m.actions.run("goal.run", "resume");
    await m.settle();
    expect(runtime.send).not.toHaveBeenCalled();
    expect(goal.pause).toHaveBeenCalledTimes(1);
    expect(m.view.frame()).toContain("Paused");
  });

  it("does not send a kick-off when the setting is off", async () => {
    const runtime = control(fakeGoal(paused));
    const m = await mount(runtime, { goal: { autoStart: false } });
    await m.actions.run("goal.run", "resume");
    expect(runtime.send).not.toHaveBeenCalled();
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
    expect(m.view.frame()).toContain("P Mission");
    expect(m.view.frame()).toContain("On hold");
    expect(m.view.frame()).toContain("Go");
    m.config.set(configWith({ goal: { enabled: false } }));
    await m.settle();
    expect(m.view.frame()).not.toContain("Mission");
  });

  it("blocked and budget-spent goals say so; a spent one offers only Done", async () => {
    const blocked = await mount(
      control(fakeGoal({ ...paused, status: "blocked", note: "Need the prod key" })),
    );
    expect(blocked.view.frame()).toContain("Needs you");
    expect(blocked.view.frame()).toContain("Resume");
    await blocked.view.unmount();
    const limited = await mount(
      control(fakeGoal({ ...paused, status: "limited", tokensUsed: 200_000 })),
    );
    expect(limited.view.frame()).toContain("Budget spent");
    expect(limited.view.frame()).toContain("0 left");
    expect(limited.view.frame()).not.toContain("Resume");
    expect(limited.view.frame()).toContain("Done");
  });
});

describe("goal text", () => {
  const words = {
    stepsLabel: "{step} turns",
    budgetLabel: "{used} of {budget} tokens · {left} left",
    usedLabel: "{used} tokens",
    elapsedLabel: "{time} active",
  };
  it("formats tokens and durations", () => {
    expect([0, 812, 1200, 12_400, 999_999, 1_300_000].map(tokens)).toEqual([
      "0",
      "812",
      "1.2k",
      "12k",
      "1M",
      "1.3M",
    ]);
    expect([5, 60, 754, 3600, 7500].map(duration)).toEqual(["5s", "1m", "12m", "1h 00m", "2h 05m"]);
  });
  it("writes the spend line with or without a budget, and the meta line", () => {
    expect(
      spendText(
        { objective: "x", status: "active", step: 0, tokensUsed: 48_200, elapsedSeconds: 0 },
        words,
      ),
    ).toBe("48k tokens");
    expect(spendText(paused, words)).toBe("48k of 200k tokens · 152k left");
    expect(metaText(paused, words)).toBe("2 turns · 12m active");
  });
  it("offers the buttons each status allows", () => {
    expect(offered("active")).toEqual({ toggle: "pause", complete: true });
    expect(offered("blocked")).toEqual({ toggle: "resume", complete: true });
    expect(offered("limited")).toEqual({ complete: true });
    expect(offered("complete")).toEqual({ complete: false });
  });
});
