import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginMessageCollapse } from "@synthryn/sypi/sdk/hooks";

/** A rewound run: the turns after `after` and before `before` (null: to the end, until a message follows `last`). */
interface Run {
  readonly after: string;
  before: string | null;
  report: string;
  last: string;
}
interface State {
  open?: { readonly after: string; readonly goal: string };
  runs: Run[];
}

const SAFE = /[^A-Za-z0-9._-]/gu;
const MAX_REPORT = 8000;

/**
 * Context checkpoints, apart from file snapshots: the model marks a point, explores, then rewinds
 * with a report. From then on each request carries the report in place of everything since the
 * point. Stored history is never touched; this only chooses what a request sends.
 */
export class Context {
  /** The newest message the last request offered, per session: where a checkpoint is taken. */
  private readonly seen = new Map<string, string>();
  private readonly cache = new Map<string, State>();
  constructor(private readonly directory: string) {}

  private file(sessionId: string) {
    return join(this.directory, `${sessionId.replace(SAFE, "_").slice(0, 120)}.context.json`);
  }
  private load(sessionId: string): State {
    let state = this.cache.get(sessionId);
    if (!state) {
      try {
        state = JSON.parse(readFileSync(this.file(sessionId), "utf8")) as State;
      } catch {
        state = { runs: [] };
      }
      this.cache.set(sessionId, state);
    }
    return state;
  }
  private save(sessionId: string, state: State) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const file = this.file(sessionId);
    writeFileSync(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  /** Drops a deleted session, so nothing still in memory is written back. */
  forget(sessionId: string) {
    this.cache.delete(sessionId);
    this.seen.delete(sessionId);
  }

  /** `message.before_request`: the runs to collapse in this request (ids it no longer offers drop out). */
  collapses(
    sessionId: string,
    offered: readonly { readonly id: string }[],
  ): PluginMessageCollapse[] {
    const newest = offered.at(-1)?.id;
    if (newest !== undefined) this.seen.set(sessionId, newest);
    const state = this.load(sessionId);
    if (state.runs.length === 0) return [];
    const at = (id: string | null) => offered.findIndex((message) => message.id === id);
    let changed = false;
    for (const run of state.runs) {
      const next = run.before === null ? offered[at(run.last) + 1] : undefined;
      if (at(run.last) >= 0 && next) {
        run.before = next.id;
        changed = true;
      }
    }
    const kept = state.runs.filter(
      (run) => at(run.after) >= 0 && (run.before === null || at(run.before) > at(run.after)),
    );
    if (kept.length !== state.runs.length || changed) {
      state.runs = kept;
      this.save(sessionId, state);
    }
    return kept.map(({ after, before, report }) => ({ after, before, report }));
  }

  /** Whether a checkpoint is waiting for its rewind. */
  goal(sessionId: string): string | undefined {
    return this.load(sessionId).open?.goal;
  }

  checkpoint(sessionId: string, goal: string): string {
    const state = this.load(sessionId);
    const after = this.seen.get(sessionId);
    if (state.open) return `A checkpoint is already open (${state.open.goal}). Rewind it first.`;
    if (after === undefined) return "No checkpoint was saved: this session has no messages yet.";
    state.open = { after, goal };
    this.save(sessionId, state);
    return "Checkpoint saved. Explore, then call rewind with a short report of what you found.";
  }

  rewind(sessionId: string, report: string): string {
    const state = this.load(sessionId);
    const { open } = state;
    if (!open) return "No checkpoint is open.";
    const last = this.seen.get(sessionId) ?? open.after;
    const text = `Report on "${open.goal}" (the exploration was rewound):\n${report}`;
    const previous = state.runs.at(-1);
    // A run still waiting for its end already covers this one: join the reports.
    if (previous?.before === null) {
      previous.report = `${previous.report}\n\n${text}`.slice(0, MAX_REPORT);
      previous.last = last;
    } else
      state.runs.push({ after: open.after, before: null, report: text.slice(0, MAX_REPORT), last });
    delete state.open;
    this.save(sessionId, state);
    return "Rewound. Requests from now on carry your report in place of the exploration.";
  }
}
