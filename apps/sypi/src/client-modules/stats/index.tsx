import { join } from "node:path";
import type { ClientModule } from "../../client-extensions/api.ts";
import { createStatsBook } from "../../features/ledger/book.ts";
import { fileStorage } from "../../features/ledger/file-storage.ts";
import { dayKey, prune } from "../../features/ledger/ledger.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import { RollupStore } from "../../features/ledger/rollups.ts";
import { createStore } from "../../state/create-store.ts";
import { createQueue, watchRuns } from "./live.ts";
import { createRollups } from "./rollup-sink.ts";
import { createStatsPage } from "./page.ts";
import { syncAll } from "./sync.ts";
import { StatsView } from "./view.tsx";

/**
 * The `/stats` page: tokens, cost, models, cache use, sessions, messages and tools by day, over a
 * time range chosen on the page. Totals come from a ledger kept on disk and updated incrementally:
 * opening the page reads at most one budget of older saved requests, and drawing it reads none.
 * `storage` and `now` are for tests; the module reads the client's state folder and the clock.
 */
export function statsModuleWith(deps?: {
  readonly storage?: (home: string) => ReturnType<typeof fileStorage>;
  readonly now?: () => number;
  /** The rollup database for the state folder `home`; the module opens `stats.sqlite` there. */
  readonly rollups?: (home: string) => RollupStore;
}): ClientModule {
  return {
    activate({ context, control, home, pages }) {
      const { client, app, config } = context;
      const now = deps?.now ?? Date.now;
      const book = createStatsBook(
        (deps?.storage ?? ((dir) => fileStorage(join(dir, "stats-ledger.json"))))(home),
      );
      prune(book.ledger, dayKey(now(), config.get().stats.utc), config.get().stats.retainDays);
      let store: RollupStore | undefined;
      let storeFailure: string | undefined;
      try {
        store = (deps?.rollups ?? ((dir) => RollupStore.open(join(dir, "stats.sqlite"))))(home);
      } catch (error) {
        storeFailure = error instanceof Error ? error.message : String(error);
      }
      const revision = createStore(0);
      const rollups = createRollups({ store, app, config, revision, now });
      const page = createStatsPage();
      const queue = createQueue();
      const source = (): RuntimeControl["stats"] => control.stats;
      let reading: AbortController | undefined;

      const read = (): void => {
        const found = source();
        if (found === undefined || page.get().reading) return;
        const ui = config.get().stats;
        reading = new AbortController();
        const { signal } = reading;
        page.set((s) => ({ ...s, reading: true, failure: undefined, more: false }));
        queue.add(async () => {
          try {
            const sink = await rollups.sink(found);
            const result = await syncAll({
              source: found,
              book,
              budget: ui.readBudget,
              model: null,
              utc: ui.utc,
              signal,
              ...(sink === undefined ? {} : { rollups: sink }),
            });
            rollups.changed();
            page.set((s) => ({
              ...s,
              reading: false,
              read: s.read + result.read,
              more: result.more,
              failure: result.failure,
            }));
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            page.set((s) => ({ ...s, reading: false, failure: reason }));
          }
        });
      };

      const stopWatching = watchRuns({ client, app, config, book, source, queue, rollups, now });
      const removePage = pages.register("stats", {
        render: ({ close }) => (
          <StatsView
            page={page}
            book={book}
            tabs={{
              store,
              profile: () => app.get().runtime?.profile,
              revision,
              failure: storeFailure,
            }}
            actions={{ close, read }}
            now={now}
          />
        ),
        onOpen() {
          const ui = config.get().stats;
          page.set({
            tab: "overview",
            trace: 0,
            detail: false,
            range: ui.defaultRange,
            metric: ui.defaultMetric,
            reading: false,
            read: 0,
            more: false,
            failure: undefined,
            unsupported: source() === undefined,
          });
          if (ui.autoRead) read();
        },
        onClose: () => reading?.abort(),
      });
      return () => {
        removePage();
        stopWatching();
        reading?.abort();
        book.dispose();
        store?.close();
      };
    },
  };
}

export const statsModule: ClientModule = statsModuleWith();
