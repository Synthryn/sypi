export type TaskOutcome = "success" | "failure";

export type UnknownCostReason = "subscription" | "usage" | "pricing";

export type AttemptCost =
  | { readonly status: "known"; readonly usd: number }
  | { readonly status: "unknown"; readonly reason: UnknownCostReason };

export interface TaskAttempt {
  readonly outcome: TaskOutcome;
  readonly cost: AttemptCost;
}

export interface TaskCostInput {
  readonly outcome: TaskOutcome;
  readonly attempts: readonly TaskAttempt[];
}

export type TotalTaskCost =
  | { readonly status: "known"; readonly usd: number }
  | {
      readonly status: "unknown";
      readonly knownSubtotalUsd: number;
      readonly unknownAttempts: Readonly<Record<UnknownCostReason, number>>;
    };

export type CostPerSuccessfulTask =
  | { readonly status: "known"; readonly usd: number }
  | {
      readonly status: "unknown";
      readonly reason: "no-successful-tasks" | "task-cost-unknown";
    };

export interface TaskCostMeasurement {
  readonly tasks: {
    readonly total: number;
    readonly successful: number;
    readonly failed: number;
  };
  readonly attempts: {
    readonly total: number;
    readonly successful: number;
    readonly failed: number;
  };
  readonly totalCost: TotalTaskCost;
  readonly costPerSuccessfulTask: CostPerSuccessfulTask;
}

/** Sum every attempt, including failures; unknown prices never become zero. */
export function summarizeTaskCosts(tasks: readonly TaskCostInput[]): TaskCostMeasurement {
  let successfulTasks = 0;
  let failedTasks = 0;
  let successfulAttempts = 0;
  let failedAttempts = 0;
  let knownSubtotalUsd = 0;
  const unknownAttempts: Record<UnknownCostReason, number> = {
    subscription: 0,
    usage: 0,
    pricing: 0,
  };

  for (const task of tasks) {
    if (task.attempts.length === 0) throw new Error("task cost requires at least one attempt");
    if (task.outcome === "success") successfulTasks += 1;
    else failedTasks += 1;

    for (const attempt of task.attempts) {
      if (attempt.outcome === "success") successfulAttempts += 1;
      else failedAttempts += 1;

      if (attempt.cost.status === "unknown") {
        unknownAttempts[attempt.cost.reason] += 1;
        continue;
      }

      const { usd } = attempt.cost;
      if (!Number.isFinite(usd) || usd < 0)
        throw new Error("known attempt cost must be finite and non-negative");
      knownSubtotalUsd += usd;
      if (!Number.isFinite(knownSubtotalUsd))
        throw new Error("known attempt cost sum must be finite");
    }
  }

  const costKnown = Object.values(unknownAttempts).every((count) => count === 0);
  const totalCost: TotalTaskCost = costKnown
    ? { status: "known", usd: knownSubtotalUsd }
    : {
        status: "unknown",
        knownSubtotalUsd,
        unknownAttempts,
      };
  const costPerSuccessfulTask: CostPerSuccessfulTask =
    successfulTasks === 0
      ? { status: "unknown", reason: "no-successful-tasks" }
      : !costKnown
        ? { status: "unknown", reason: "task-cost-unknown" }
        : { status: "known", usd: knownSubtotalUsd / successfulTasks };

  return {
    tasks: { total: tasks.length, successful: successfulTasks, failed: failedTasks },
    attempts: {
      total: successfulAttempts + failedAttempts,
      successful: successfulAttempts,
      failed: failedAttempts,
    },
    totalCost,
    costPerSuccessfulTask,
  };
}
