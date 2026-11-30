import type { GoalControl, GoalView } from "../../runtime/control.ts";
import type { FixtureScript } from "./runtime.ts";

/** A goal at one status; the runtime attaches an in-memory goal control that starts from it. */
const goalAt = (status: GoalView["status"], note: string): FixtureScript => ({
  goal: {
    objective: "Make the retry loop survive a flaky network without losing requests",
    status,
    step: status === "complete" ? 7 : 3,
    note,
    tokensUsed: status === "complete" ? 182_000 : 64_000,
    tokenBudget: 200_000,
    elapsedSeconds: status === "complete" ? 2_460 : 540,
  },
  async run(turn) {
    turn.begin("Work on the goal.");
    await turn.say("assistant-1", "assistant", "Working through the goal one step at a time.");
  },
});

export const goalActive = goalAt("active", "Wrote the backoff cap and a test for it.");
export const goalPaused = goalAt("paused", "Paused after the backoff cap landed.");
export const goalComplete = goalAt(
  "complete",
  "All cases pass; the loop no longer drops requests.",
);

/** An in-memory goal package: pause, resume and complete change the status the card shows. */
export function fixtureGoal(initial: GoalView): GoalControl {
  let view: GoalView | undefined = initial;
  const listeners = new Set<() => void>();
  const set = (next: GoalView | undefined) => {
    view = next;
    for (const listener of listeners) listener();
    return Promise.resolve({ ok: true as const });
  };
  const to = (status: GoalView["status"]) =>
    view === undefined ? set(view) : set({ ...view, status });
  return {
    state: () => Promise.resolve(view),
    onChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start: () => Promise.resolve({ ok: false, reason: "the fixture goal is fixed" }),
    resume: () => to("active"),
    pause: () => to("paused"),
    complete: () => to("complete"),
    drop: () => set(undefined),
  };
}
