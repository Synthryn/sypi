import type { GoalView } from "../../runtime/control.ts";
import { fill } from "../../text/template.ts";

/** Whole tokens as `812`, `12.4k` or `1.3M`. */
export function tokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 999_500) return `${(count / 1e3).toFixed(count < 1e4 ? 1 : 0).replace(/\.0$/u, "")}k`;
  return `${(count / 1e6).toFixed(1).replace(/\.0$/u, "")}M`;
}

/** Seconds as `45s`, `12m` or `2h 05m`. */
export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

interface Words {
  readonly stepsLabel: string;
  readonly budgetLabel: string;
  readonly usedLabel: string;
  readonly elapsedLabel: string;
}

/** The budget line: spend against the budget with what is left, or the plain spend. */
export function spendText(goal: GoalView, words: Words): string {
  return goal.tokenBudget === undefined
    ? fill(words.usedLabel, { used: tokens(goal.tokensUsed) })
    : fill(words.budgetLabel, {
        used: tokens(goal.tokensUsed),
        budget: tokens(goal.tokenBudget),
        left: tokens(Math.max(0, goal.tokenBudget - goal.tokensUsed)),
      });
}

/** The status line text: the status word and the spend. */
export const segmentText = (
  goal: GoalView,
  words: Words & {
    readonly labels: Readonly<Record<GoalView["status"], string>>;
    readonly segmentFormat: string;
  },
): string =>
  fill(words.segmentFormat, { label: words.labels[goal.status], spend: spendText(goal, words) });

/** The small print: turns run and time active. */
export const metaText = (goal: GoalView, words: Words): string =>
  [
    fill(words.stepsLabel, { step: goal.step }),
    fill(words.elapsedLabel, { time: duration(goal.elapsedSeconds) }),
  ]
    .filter((part) => part !== "")
    .join(" \u00b7 ");

/** Which buttons the card offers for a status. */
export function offered(status: GoalView["status"]): {
  readonly toggle?: "pause" | "resume";
  readonly complete: boolean;
} {
  switch (status) {
    case "active":
      return { toggle: "pause", complete: true };
    case "paused":
    case "blocked":
      return { toggle: "resume", complete: true };
    case "limited":
      return { complete: true };
    case "complete":
      return { complete: false };
  }
}
