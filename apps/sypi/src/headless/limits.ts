import type { HeadlessOptions } from "./args.ts";

export interface GuardHooks {
  /** The session's cost so far in US dollars; `null` when the provider reported none. */
  readonly cost: () => Promise<number | null>;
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
  /** The run is over. */
  end(): void;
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
    if (now === null || start === undefined || start === null || tripped) return;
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
          (spent) => spent ?? 0,
          () => null,
        );
      if (limits.maxTime !== undefined) {
        timer = setTimeout(
          () => trip("max-time", `the run passed --max-time ${limits.maxTime}s`),
          limits.maxTime * 1000,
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
      void check(true).catch(() => undefined);
    },
    rebase() {
      baseline = undefined;
      costBreach = undefined;
    },
    breach: () => breach,
    refusal: () => costBreach,
  };
}
