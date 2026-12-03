import type { ModelsConfig } from "../../config/domains/models.ts";
import type { CustomFileState, ModelsSource } from "../../runtime/models.ts";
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
  /** Shows the state the provider list carried, then asks the runtime for the current one. */
  load(listed: CustomFileState | undefined): Promise<void>;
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
}): CustomFile {
  const state = createStore<CustomFileView>(EMPTY);
  const run = async (operation: "status" | "reload" | "open"): Promise<void> => {
    const { source } = deps;
    if (source.customFile === undefined || state.get().busy) return;
    state.set((s) => ({ ...s, busy: true, error: undefined, note: undefined }));
    const result = await source.customFile(operation);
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
  };
  return {
    state,
    async load(listed) {
      state.set({ ...EMPTY, file: listed });
      if (listed?.enabled === true) await run("status");
    },
    reload: () => run("reload"),
    open: () => run("open"),
    act: async (id) => {
      if (id === "reload" || id === "open") await run(id);
    },
  };
}
