import type { HomeConfig } from "../../config/domains/home.ts";
import type { StatsConfig } from "../../config/domains/stats.ts";
import type { LibraryControl, LibrarySession } from "../../runtime/control.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import type { ActivityBook } from "./activity.ts";
import { todayUsage, type Today } from "./today.ts";
import type { readWorkspace, WorkspaceInfo } from "./workspace.ts";

/** One session as a card shows it. */
export interface SessionRow {
  readonly id: string;
  readonly title: string | null;
  readonly pinned: boolean;
  readonly workspace: string | undefined;
  readonly messages: number | undefined;
  readonly at: number | undefined;
}

/** `undefined` while a part is still being read. */
export interface HomeState {
  readonly sessions: readonly SessionRow[] | undefined;
  readonly workspace: WorkspaceInfo | undefined;
  /** Why the catalogue could not be listed; `sessions` is empty then, but nothing says there are none. */
  readonly sessionsError?: string | undefined;
  /** `null`: read, nothing used today. */
  readonly usage: Today | null | undefined;
}

export interface HomeData {
  readonly state: Store<HomeState>;
  /** Reads everything again, each part on its own: the first paint never waits for one. */
  refresh(directory: string | undefined): void;
  /** The tip index for this opening; every call moves on by one. */
  nextTip(count: number): number;
}

const byRecency = (a: { sequence: string }, b: { sequence: string }): number => {
  const diff = BigInt(b.sequence) - BigInt(a.sequence);
  return diff > 0n ? 1 : diff < 0n ? -1 : 0;
};

export function createHomeData(deps: {
  readonly library: () => LibraryControl | undefined;
  readonly activity: () => ActivityBook;
  readonly ledger: () => string | undefined;
  readonly config: () => {
    readonly home: HomeConfig;
    readonly utc: StatsConfig["utc"];
    /** The name a new session gets: a catalogue title that is only this says nothing. */
    readonly placeholder: string;
    /** `git.enabled`: off, the workspace card reads no branch. */
    readonly git: boolean;
  };
  readonly now: () => number;
  readonly workspace: typeof readWorkspace;
  /** The session the composer is in now; never offered for resuming. */
  readonly active: () => string | undefined;
  /** Where the tips start, in [0, 1). */
  readonly seed: number;
}): HomeData {
  const state = createStore<HomeState>({
    sessions: undefined,
    workspace: undefined,
    usage: undefined,
  });
  let generation = 0;
  let opened = 0;
  const patch = (next: Partial<HomeState>): void => state.set((s) => ({ ...s, ...next }));
  return {
    state,
    nextTip(count) {
      opened += 1;
      return count === 0 ? 0 : (Math.floor(deps.seed * count) + opened - 1) % count;
    },
    refresh(directory) {
      generation += 1;
      const mine = generation;
      const { home, utc, placeholder, git } = deps.config();
      const live = (apply: () => void): void => {
        if (mine === generation) apply();
      };
      if (home.show.usage) {
        patch({ usage: todayUsage(deps.ledger(), deps.now(), utc) ?? null });
      }
      if (home.show.workspace && directory !== undefined) {
        void (async () => {
          const workspace = await deps.workspace(directory, home.projectTypes, git);
          live(() => patch({ workspace }));
        })();
      }
      const library = deps.library();
      if (!home.show.sessions && !home.show.pinned) return;
      if (library === undefined) {
        patch({ sessions: [] });
        return;
      }
      void (async () => {
        let listed: readonly LibrarySession[];
        try {
          listed = await library.list();
        } catch (error) {
          live(() =>
            patch({
              sessions: [],
              sessionsError: error instanceof Error ? error.message : String(error),
            }),
          );
          return;
        }
        const book = deps.activity();
        const named = (session: (typeof listed)[number]): string | null =>
          session.title === null || session.title === placeholder
            ? (book[session.id]?.title ?? session.title)
            : session.title;
        const rows = listed
          .filter((session) => !session.archived && session.id !== deps.active())
          .toSorted(byRecency)
          .map(
            (session): SessionRow => ({
              id: session.id,
              title: named(session),
              pinned: session.pinned,
              workspace: book[session.id]?.workspace,
              messages: book[session.id]?.messages,
              at: book[session.id]?.at,
            }),
          );
        live(() => patch({ sessions: rows, sessionsError: undefined }));
      })();
    },
  };
}
