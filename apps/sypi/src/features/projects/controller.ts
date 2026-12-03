import type { ActionRegistry } from "../../actions/registry.ts";
import type { ProjectsConfig } from "../../config/domains/projects.ts";
import type { AppStore } from "../../state/app-state.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import type { LedgerStorage } from "../ledger/book.ts";
import { parseActivity, type ActivityBook } from "../home/activity.ts";
import { readFolder } from "./folder.ts";
import {
  forget,
  ordered,
  parseProjects,
  remember,
  seed,
  sessionCounts,
  togglePin,
  type FolderInfo,
  type Project,
} from "./model.ts";

export interface ProjectsState {
  readonly open: boolean;
  readonly list: readonly Project[];
  readonly info: Readonly<Record<string, FolderInfo>>;
  readonly counts: ReadonlyMap<string, number>;
}

export interface Projects {
  readonly state: Store<ProjectsState>;
  readonly now: () => number;
  /** Reads the folders' branches and the session counts again. */
  refresh(): void;
  open(): void;
  close(): void;
  pin(path: string): void;
  remove(path: string): void;
  /** Moves the session to the project (the `/cd` path), in a new tab when asked. */
  launch(path: string, newTab: boolean): Promise<void>;
  stop(): void;
}

/**
 * The folders the runtime has been opened in, with a pin and a last-used time each. A folder is
 * remembered when the session's workspace becomes it; the sessions' own record
 * (`home-activity.json`) gives the first list and the session counts. Nothing is read from a
 * folder until the switcher or the home card is shown.
 */
export function createProjects(deps: {
  readonly app: AppStore;
  readonly actions: ActionRegistry;
  readonly storage: LedgerStorage;
  readonly activity: () => string | undefined;
  readonly config: () => ProjectsConfig;
  /** `git.enabled`: off, a folder's branch is not read. */
  readonly git?: () => boolean;
  readonly now: () => number;
  readonly folder?: typeof readFolder;
}): Projects {
  const readOne = deps.folder ?? readFolder;
  const book = (): ActivityBook => parseActivity(deps.activity());
  const saved = deps.storage.read();
  const first = saved === undefined ? seed(book(), deps.config().listSize) : parseProjects(saved);
  const state = createStore<ProjectsState>({
    open: false,
    list: first,
    info: {},
    counts: new Map(),
  });
  const patch = (next: Partial<ProjectsState>): void => state.set((s) => ({ ...s, ...next }));
  const keep = (list: readonly Project[]): void => {
    patch({ list });
    try {
      deps.storage.write(JSON.stringify(list));
    } catch {
      // A full disk must not break the session: the list is a convenience.
    }
  };
  const current = (): string | undefined => deps.app.get().runtime?.workspace;
  let last: string | undefined;
  const note = (): void => {
    const path = current();
    if (path === undefined || path === last) return;
    last = path;
    keep(remember(state.get().list, path, deps.now(), deps.config().listSize));
  };
  note();
  if (saved === undefined && state.get().list.length > 0) keep(state.get().list);
  const stopWatching = deps.app.subscribe(note);
  let generation = 0;
  const refresh = (): void => {
    generation += 1;
    const mine = generation;
    patch({ counts: sessionCounts(book()) });
    for (const { path } of ordered(state.get().list).slice(0, deps.config().listSize)) {
      void (async () => {
        const found = await readOne(path, deps.git?.() ?? true);
        if (mine === generation) patch({ info: { ...state.get().info, [path]: found } });
      })();
    }
  };
  return {
    state,
    now: deps.now,
    refresh,
    open() {
      patch({ open: true });
      refresh();
    },
    close: () => patch({ open: false }),
    pin: (path) => keep(togglePin(state.get().list, path)),
    remove: (path) => keep(forget(state.get().list, path)),
    async launch(path, newTab) {
      patch({ open: false });
      if (newTab && !(await deps.actions.run("session.new")).ok) return;
      if (path !== current()) await deps.actions.run("workspace.cd", path);
    },
    stop() {
      generation += 1;
      stopWatching();
    },
  };
}
