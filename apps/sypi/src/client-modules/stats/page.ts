import type { StatsMetric, StatsRange } from "../../config/domains/stats.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export type StatsTab = "overview" | "speed" | "cache" | "errors" | "traces";
export const TABS: readonly StatsTab[] = ["overview", "speed", "cache", "errors", "traces"];

export interface StatsState {
  readonly tab: StatsTab;
  /** The trace row the cursor is on, newest first. */
  readonly trace: number;
  /** The Traces tab shows the details of that row. */
  readonly detail: boolean;
  readonly range: StatsRange;
  readonly metric: StatsMetric;
  /** History is being read. */
  readonly reading: boolean;
  /** Requests read from history since the page opened. */
  readonly read: number;
  /** A read stopped at its budget with older requests left. */
  readonly more: boolean;
  readonly failure: string | undefined;
  /** The runtime cannot list saved requests: only live activity is counted. */
  readonly unsupported: boolean;
}

export const createStatsPage = (): Store<StatsState> =>
  createStore<StatsState>({
    tab: "overview",
    trace: 0,
    detail: false,
    range: "medium",
    metric: "tokens",
    reading: false,
    read: 0,
    more: false,
    failure: undefined,
    unsupported: false,
  });

export const METRICS: readonly StatsMetric[] = ["tokens", "cost", "sessions", "messages"];
