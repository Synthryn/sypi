import type { ModelsConfig } from "../../config/domains/models.ts";
import type { CustomFileState, ModelsSource, ProviderListing } from "../../runtime/models.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

/** What the provider list shows of the user's providers file. */
export interface CustomFileView {
  /** Absent until reported, and while the file is turned off. */
  readonly file: CustomFileState | undefined;
  /** Why the runtime could not report or reload it. */
  readonly error: string | undefined;
  /** Confirmation after Open, naming where the file is. */
  readonly note: string | undefined;
  readonly busy: boolean;
}

const EMPTY: CustomFileView = { file: undefined, error: undefined, note: undefined, busy: false };

export interface CustomFile {
  readonly state: Store<CustomFileView>;
  /** Shows the state the provider list carried. */
  load(listed: CustomFileState | undefined): void;
  reload(): Promise<void>;
  /** Creates the file when missing; the view then names its path. */
  open(): Promise<void>;
  /** Runs the list row `id` ("reload" or "open"); the status and problem rows do nothing. */
  act(id: string): Promise<void>;
}

/** The providers file section of the provider list: its status, problems, reload and open. */
export function createCustomFile(deps: {
  readonly source: ModelsSource;
  readonly config: () => ModelsConfig;
  /** The file was read again: the provider list it feeds, asked for anew. */
  readonly listed?: (listing: Extract<ProviderListing, { ok: true }>) => void;
}): CustomFile {
  const state = createStore<CustomFileView>(EMPTY);
  /** Counts loads and operations, so an older answer never overwrites a newer state. */
  let latest = 0;
  const run = async (operation: "reload" | "open"): Promise<void> => {
    const { source } = deps;
    if (source.customFile === undefined || state.get().busy) return;
    const mine = ++latest;
    state.set((s) => ({ ...s, busy: true, error: undefined, note: undefined }));
    const result = await source.customFile(operation);
    if (mine !== latest) return;
    if (!result.ok) {
      state.set((s) => ({
        ...s,
        busy: false,
        error: fill(deps.config().customFileFailed, { reason: result.reason }),
      }));
      return;
    }
    state.set({
      file: result.state,
      error: undefined,
      busy: false,
      note:
        operation === "open"
          ? fill(deps.config().customFileOpened, { path: result.state.path })
          : undefined,
    });
    const listing = await source.providers();
    if (mine === latest && listing.ok) deps.listed?.(listing);
  };
  return {
    state,
    load(listed) {
      latest++;
      state.set({ ...EMPTY, file: listed });
    },
    reload: () => run("reload"),
    open: () => run("open"),
    act: async (id) => {
      if (id === "reload" || id === "open") await run(id);
    },
  };
}
