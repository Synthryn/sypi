import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import { createStatsBook, type LedgerStorage } from "./book.ts";
import { dayKey, prune } from "./ledger.ts";
import { createQueue, watchRuns } from "./live.ts";
import { createStatsPage } from "./page.ts";
import { syncAll } from "./sync.ts";
import { StatsView } from "./view.tsx";

export const STATS_OPEN = "stats.open";

/**
 * `/stats`: tokens, cost, models, cache use, sessions, messages and tools by day, over a time range
 * chosen on the page. Totals come from a ledger kept on disk and updated incrementally: opening the
 * page reads at most one budget of older saved requests, and drawing it reads none.
 */
export function statsFeature(deps: {
  readonly control: RuntimeControl;
  readonly storage: LedgerStorage;
  /** Clock; the ledger dates what happens by it. */
  readonly now?: () => number;
}): Feature {
  return {
    id: "stats",
    install({ slots, actions, client, app, config }) {
      const now = deps.now ?? Date.now;
      const book = createStatsBook(deps.storage);
      prune(book.ledger, dayKey(now(), config.get().stats.utc), config.get().stats.retainDays);
      const page = createStatsPage();
      const queue = createQueue();
      const source = (): RuntimeControl["stats"] => deps.control.stats;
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
            const result = await syncAll({
              source: found,
              book,
              budget: ui.readBudget,
              stamp: null,
              model: null,
              utc: ui.utc,
              signal,
            });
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
      const close = (): void => {
        reading?.abort();
        page.set((s) => ({ ...s, open: false }));
      };

      const unbind = bindPage(slots, "stats", page, () => (
        <StatsView page={page} book={book} actions={{ close, read }} now={now} />
      ));
      const stopWatching = watchRuns({
        client,
        app,
        config,
        book,
        source,
        queue,
        now,
      });
      const undo = actions.provide({
        id: STATS_OPEN,
        title: "Stats",
        slash: ["stats"],
        run() {
          const ui = config.get().stats;
          page.set({
            open: true,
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
      });
      return () => {
        undo();
        stopWatching();
        unbind();
        reading?.abort();
        book.dispose();
      };
    },
  };
}
