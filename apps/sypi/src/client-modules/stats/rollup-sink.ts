import type { SypiConfig } from "../../config/schema.ts";
import type { ModelPrice, StatsSource } from "../../runtime/stats-source.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { Store } from "../../state/create-store.ts";
import { dayKey } from "../../features/ledger/ledger.ts";
import { floorDay, type RollupStore } from "../../features/ledger/rollups.ts";
import type { RollupSink } from "./sync.ts";

/** Hands sync jobs the rollup store bound to the profile that is open when the job starts. */
export interface Rollups {
  /** `undefined` when there is no store or no profile; prunes what the retention setting drops. */
  sink(source: StatsSource): Promise<RollupSink | undefined>;
  /** Call after a job that may have recorded: the tabs redraw. */
  changed(): void;
}

export function createRollups(deps: {
  readonly store: RollupStore | undefined;
  readonly app: AppStore;
  readonly config: Store<SypiConfig>;
  readonly revision: Store<number>;
  readonly now: () => number;
}): Rollups {
  const { store, app, config, revision, now } = deps;
  let priced:
    | { readonly source: StatsSource; readonly prices: Promise<ReadonlyMap<string, ModelPrice>> }
    | undefined;
  const pricesOf = (source: StatsSource): Promise<ReadonlyMap<string, ModelPrice>> => {
    if (priced?.source !== source) {
      priced = {
        source,
        prices: (source.prices?.() ?? Promise.resolve(new Map<string, ModelPrice>())).catch(
          () => new Map<string, ModelPrice>(),
        ),
      };
    }
    return priced.prices;
  };
  return {
    async sink(source) {
      const profile = app.get().runtime?.profile;
      if (store === undefined || profile === undefined) return undefined;
      const ui = config.get().stats;
      store.prune(profile, floorDay(dayKey(now(), ui.utc), ui.retainDays));
      const prices = await pricesOf(source);
      return {
        store,
        profile,
        traceLimit: ui.traceLimit,
        price: (model) => (model === null ? null : (prices.get(model) ?? null)),
        cacheReadShare: ui.cacheReadPercent / 100,
      };
    },
    changed: () => revision.set((value) => value + 1),
  };
}
