import type { SypiConfig } from "../../config/schema.ts";
import type { StatsSource } from "../../runtime/stats-source.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Entities, RunEntity } from "../../state/entities.ts";
import type { Store } from "../../state/create-store.ts";
import type { StatsBook } from "../../features/ledger/book.ts";
import { addMessage, addTool, dayKey } from "../../features/ledger/ledger.ts";
import type { Rollups } from "./rollup-sink.ts";
import { syncActive } from "./sync.ts";

/** Runs jobs one after another; a failed job does not stop the ones behind it. */
export interface Queue {
  add(job: () => Promise<void>): void;
  /** Resolves when every job added so far has ended. */
  idle(): Promise<void>;
}

export function createQueue(): Queue {
  let tail: Promise<void> = Promise.resolve();
  return {
    add(job) {
      tail = tail.then(job).catch(() => undefined);
    },
    idle: () => tail,
  };
}

interface Counted {
  /** Live messages already counted, by session. */
  messages: number;
  calls: Set<string>;
}

/**
 * Counts what happens while the client is open: when a run ends, the session's new messages and
 * finished tool calls go on today's page of the ledger, and the requests the run made are read
 * and counted. History opened from the library is not live and is never counted here.
 */
export function watchRuns(deps: {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly config: Store<SypiConfig>;
  readonly book: StatsBook;
  readonly source: () => StatsSource | undefined;
  readonly queue: Queue;
  readonly rollups: Rollups;
  readonly now: () => number;
}): () => void {
  const { client, app, config, book, source, queue, rollups, now } = deps;
  const counted = new Map<string, Counted>();
  const running = new Set<string>();
  let seen: Entities["runs"] = client.get().entities.runs;
  const counterOf = (sessionId: string): Counted => {
    const held = counted.get(sessionId);
    if (held !== undefined) return held;
    const fresh: Counted = { messages: 0, calls: new Set() };
    counted.set(sessionId, fresh);
    return fresh;
  };

  const settle = (run: RunEntity): void => {
    const ui = config.get().stats;
    const { entities } = client.get();
    const session = entities.sessions[run.sessionId];
    if (session === undefined) return;
    const day = dayKey(now(), ui.utc);
    const held = counterOf(run.sessionId);
    const live = session.messageIds.slice(session.historyIds?.length ?? 0);
    for (const id of live.slice(held.messages)) {
      const role = entities.messages[id]?.role;
      if (role === "user" || role === "assistant") addMessage(book.ledger, day, run.sessionId);
    }
    held.messages = live.length;
    for (const id of live) {
      for (const callId of entities.messages[id]?.toolCallIds ?? []) {
        const call = entities.toolCalls[callId];
        if (call === undefined || call.status === "running" || held.calls.has(callId)) continue;
        held.calls.add(callId);
        addTool(book.ledger, day, run.sessionId, call.name, call.status !== "failed");
      }
    }
    book.commit();
    queue.add(async () => {
      const found = source();
      if (found === undefined) return;
      const sink = await rollups.sink(found);
      await syncActive({
        source: found,
        book,
        budget: ui.readBudget,
        model: app.get().runtime?.model ?? null,
        utc: ui.utc,
        ...(sink === undefined ? {} : { rollups: sink }),
      });
      rollups.changed();
    });
  };

  const begin = (): void => {
    const ui = config.get().stats;
    const found = source();
    const session = found?.active();
    // A session never read has no mark: read what it already holds before this run adds to it, so
    // the model of the open session is only credited to the requests this run makes.
    if (
      found === undefined ||
      session === undefined ||
      book.ledger.sessions[session.id] !== undefined
    ) {
      return;
    }
    queue.add(async () => {
      const sink = await rollups.sink(found);
      await syncActive({
        source: found,
        book,
        budget: ui.readBudget,
        model: null,
        utc: ui.utc,
        ...(sink === undefined ? {} : { rollups: sink }),
      });
      rollups.changed();
    });
  };

  const stop = client.subscribe(() => {
    const { runs } = client.get().entities;
    if (runs === seen) return;
    seen = runs;
    if (!config.get().stats.trackLive) return;
    for (const run of Object.values(runs)) {
      if (run.status === "running") {
        if (!running.has(run.id)) {
          running.add(run.id);
          begin();
        }
      } else if (running.delete(run.id)) settle(run);
    }
  });
  return stop;
}
