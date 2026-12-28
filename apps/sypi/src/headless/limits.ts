import type { SessionUsage } from "../runtime/control.ts";
import type { SubagentView } from "../runtime/subagents.ts";
import type { HeadlessOptions } from "./args.ts";

/** US dollars; `null` before any answer, "unpriced" when answered requests have no price. */
export type Spend = number | null | "unpriced";

export function spendOf(
  usage: SessionUsage | undefined,
  agents: readonly Pick<SubagentView, "usage">[] = [],
): Spend {
  const children = agents.reduce((sum, agent) => sum + (agent.usage?.costMicroUsd ?? 0), 0) / 1e6;
  if (usage === undefined) return children > 0 ? children : null;
  const answered = usage.input.value !== null || usage.output.value !== null;
  // shortcut: a session or child with only some requests priced is held to the priced ones.
  const own = usage.cost.value;
  if (own === null && answered) return "unpriced";
  return children > 0 ? (own ?? 0) + children : own;
}

export interface GuardHooks {
  /** The session's spend so far: see `spendOf`. */
  readonly cost: () => Promise<Spend>;
  /** Stops the run in flight; resolves once the runtime acknowledged. */
  readonly stop: () => Promise<unknown>;
  /** A limit was reached and the run has been asked to stop. */
  readonly breached: (limit: "max-time" | "max-cost", message: string) => void;
  readonly warn: (message: string) => void;
  /** Milliseconds between cost reads while a run is going. */
  readonly pollMs?: number;
}

export interface Guard {
  /** A run starts: its time limit begins and the cost is watched. */
  begin(): Promise<void>;
  /** The run is over; resolves once its spend was read one last time. */
  end(): Promise<void>;
  /** The session changed: spending is counted from the next run on, and a cost breach is forgiven. */
  rebase(): void;
  /** Why the guard stopped the run now going, as soon as it did (before the runtime acknowledged). */
  breach(): string | undefined;
  /** Why no further run may start (the cost limit stays reached for good); `undefined` when one may. */
  refusal(): string | undefined;
}

const dollars = (usd: number): string => `$${usd.toFixed(usd < 0.01 ? 4 : 2)}`;

/**
 * `--max-time` bounds each run, `--max-cost` the money spent since the first run began, `--warn-cost`
 * warns once. A breach stops the run through the runtime's own stop and is reported once.
 */
export function createGuard(
  limits: Pick<HeadlessOptions, "maxTime" | "maxCost" | "warnCost">,
  hooks: GuardHooks,
): Guard {
  const watchesCost = limits.maxCost !== undefined || limits.warnCost !== undefined;
  let timer: NodeJS.Timeout | undefined;
  let poller: NodeJS.Timeout | undefined;
  let baseline: Promise<number | null> | undefined;
  let costBreach: string | undefined;
  let tripped = false;
  let breach: string | undefined;
  let warned = false;
  let unpricedWarned = false;

  const trip = (limit: "max-time" | "max-cost", message: string): void => {
    if (tripped) return;
    tripped = true;
    breach = message;
    if (limit === "max-cost") costBreach = message;
    // Stopping first lets the run settle before anything reports it.
    void hooks.stop().finally(() => hooks.breached(limit, message));
  };

  const check = async (over = false): Promise<void> => {
    if (tripped || !watchesCost) return;
    const [start, now] = await Promise.all([baseline, hooks.cost()]);
    if (now === "unpriced" && !unpricedWarned) {
      unpricedWarned = true;
      const flag = limits.maxCost === undefined ? "--warn-cost" : "--max-cost";
      hooks.warn(`no price is known for this model, so ${flag} cannot apply`);
    }
    if (typeof now !== "number" || typeof start !== "number" || tripped) return;
    const spent = now - start;
    if (!warned && limits.warnCost !== undefined && spent >= limits.warnCost) {
      warned = true;
      hooks.warn(`cost ${dollars(spent)} reached --warn-cost ${dollars(limits.warnCost)}`);
    }
    if (limits.maxCost === undefined || spent < limits.maxCost) return;
    // A run that ended between two polls has nothing left to stop; the next run is still refused.
    if (over) costBreach = `cost ${dollars(spent)} reached --max-cost ${dollars(limits.maxCost)}`;
    else trip("max-cost", `cost ${dollars(spent)} reached --max-cost ${dollars(limits.maxCost)}`);
  };

  return {
    async begin() {
      // Read before the run's first request goes out: the baseline is the spend from before it.
      tripped = false;
      breach = undefined;
      // No usage yet is nothing spent; a failed read means no baseline (the limit then waits).
      if (watchesCost)
        baseline ??= hooks.cost().then(
          (spent) => (typeof spent === "number" ? spent : 0),
          () => null,
        );
      if (limits.maxTime !== undefined) {
        timer = setTimeout(
          () => trip("max-time", `the run passed --max-time ${limits.maxTime}s`),
          // Node fires a longer timer at once.
          Math.min(limits.maxTime * 1000, 2 ** 31 - 1),
        );
      }
      if (watchesCost)
        poller = setInterval(() => void check().catch(() => undefined), hooks.pollMs ?? 1000);
      await baseline;
    },
    end() {
      clearTimeout(timer);
      clearInterval(poller);
      timer = poller = undefined;
      // One last read: a run can end between two polls.
      return check(true).catch(() => undefined);
    },
    rebase() {
      baseline = undefined;
      costBreach = undefined;
    },
    breach: () => breach,
    refusal: () => costBreach,
  };
}
