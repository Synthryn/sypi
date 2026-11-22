import { sessionTitleKey } from "../../../../../packages/protocol/src/session-catalog.ts";
import type { LibraryConfig } from "../../config/domains/library.ts";
import type {
  ControlResult,
  LibraryChange,
  LibraryControl,
  LibrarySession,
} from "../../runtime/control.ts";
import { createStore, type Store } from "../../state/store.ts";

export type LibraryOrder = LibraryConfig["order"];
export type LibraryView = LibraryConfig["view"];

export interface LibraryState {
  readonly open: boolean;
  readonly status: "loading" | "ready" | "unavailable";
  readonly sessions: readonly LibrarySession[];
  readonly query: string;
  readonly order: LibraryOrder;
  readonly view: LibraryView;
  /** Id of the selected session. */
  readonly selected: string | undefined;
  /** The new name being typed; `undefined` while browsing. */
  readonly renaming: string | undefined;
  /** The last refusal or failure, until the next change. */
  readonly notice: string | undefined;
}

export interface Library {
  readonly state: Store<LibraryState>;
  /** The listed sessions under the current search, view and order; pinned ones first. */
  visible(state?: LibraryState): readonly LibrarySession[];
  open(): Promise<void>;
  close(): void;
  setQuery(query: string): void;
  move(delta: number): void;
  select(id: string): void;
  cycleView(): void;
  toggleOrder(): void;
  togglePin(): Promise<void>;
  toggleArchive(): Promise<void>;
  startRename(): void;
  setRenameText(text: string): void;
  commitRename(): Promise<void>;
  cancelRename(): void;
  /** The selected session, opened by `onOpen`; the library closes once it opened, else shows why not. */
  activate(): Promise<void>;
}

const VIEWS: readonly LibraryView[] = ["active", "archived", "all"];

/** Larger admission sequence first; sequences are decimal strings of any length. */
const recent = (a: LibrarySession, b: LibrarySession): number =>
  b.sequence.length - a.sequence.length || b.sequence.localeCompare(a.sequence);

export function sortSessions(
  sessions: readonly LibrarySession[],
  order: LibraryOrder,
  untitled: (session: LibrarySession) => string,
): LibrarySession[] {
  return sessions.toSorted(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      (order === "title"
        ? sessionTitleKey(untitled(a)).localeCompare(sessionTitleKey(untitled(b)))
        : recent(a, b)) ||
      a.id.localeCompare(b.id),
  );
}

export function createLibrary(deps: {
  readonly control: () => LibraryControl | undefined;
  readonly config: () => LibraryConfig;
  /** Opens a session; a refusal keeps the library open with the reason. */
  readonly onOpen: (session: LibrarySession) => Promise<ControlResult>;
}): Library {
  const state = createStore<LibraryState>({
    open: false,
    status: "loading",
    sessions: [],
    query: "",
    order: deps.config().order,
    view: deps.config().view,
    selected: undefined,
    renaming: undefined,
    notice: undefined,
  });
  const patch = (next: Partial<LibraryState>): void => state.set((s) => ({ ...s, ...next }));
  const titleOf = (session: LibrarySession): string => session.title ?? deps.config().untitled;

  // One sort per change of the inputs: moving the selection reuses it.
  let cache: { key: readonly unknown[]; list: readonly LibrarySession[] } | undefined;
  const visible = (s: LibraryState = state.get()): readonly LibrarySession[] => {
    const key = [s.sessions, s.query, s.order, s.view, deps.config().untitled];
    if (cache !== undefined && key.every((part, at) => part === cache?.key[at])) return cache.list;
    const query = sessionTitleKey(s.query.trim());
    const shown = s.sessions.filter(
      (session) =>
        (s.view === "all" || session.archived === (s.view === "archived")) &&
        (query === "" ||
          sessionTitleKey(titleOf(session)).includes(query) ||
          session.id.includes(query)),
    );
    cache = { key, list: sortSessions(shown, s.order, titleOf) };
    return cache.list;
  };
  /** Keeps the selection on a listed session, the first one when it fell out. */
  const reselect = (): void => {
    const list = visible();
    const selected = state.get().selected;
    if (!list.some((session) => session.id === selected)) patch({ selected: list[0]?.id });
  };
  const current = (): LibrarySession | undefined =>
    state.get().sessions.find((session) => session.id === state.get().selected);

  async function change(edit: (session: LibrarySession) => LibraryChange): Promise<void> {
    const session = current();
    const control = deps.control();
    if (session === undefined || control === undefined) return;
    const result = await control.update(session, edit(session));
    if (!result.ok) {
      patch({ notice: result.reason });
      return;
    }
    state.set((s) => ({
      ...s,
      notice: undefined,
      sessions: s.sessions.map((item) => (item.id === session.id ? result.session : item)),
    }));
    reselect();
  }

  return {
    state,
    visible,
    async open() {
      const config = deps.config();
      patch({
        open: true,
        query: "",
        order: config.order,
        view: config.view,
        renaming: undefined,
        notice: undefined,
      });
      const control = deps.control();
      if (control === undefined) {
        patch({ status: "unavailable", sessions: [] });
        return;
      }
      patch({ status: "loading" });
      try {
        patch({ status: "ready", sessions: await control.list() });
      } catch (error) {
        patch({ status: "ready", notice: error instanceof Error ? error.message : String(error) });
      }
      reselect();
    },
    close: () => patch({ open: false, renaming: undefined }),
    setQuery(query) {
      patch({ query, notice: undefined });
      reselect();
    },
    move(delta) {
      const list = visible();
      if (list.length === 0) return;
      const at = list.findIndex((session) => session.id === state.get().selected);
      const next = Math.min(list.length - 1, Math.max(0, (at < 0 ? 0 : at) + delta));
      patch({ selected: list[next]?.id });
    },
    select: (id) => patch({ selected: id }),
    cycleView() {
      const view = VIEWS[(VIEWS.indexOf(state.get().view) + 1) % VIEWS.length] ?? "active";
      patch({ view });
      reselect();
    },
    toggleOrder: () => patch({ order: state.get().order === "recent" ? "title" : "recent" }),
    togglePin: () => change((session) => ({ pinned: !session.pinned })),
    toggleArchive: () => change((session) => ({ archived: !session.archived })),
    startRename() {
      const session = current();
      if (session !== undefined) patch({ renaming: session.title ?? "", notice: undefined });
    },
    setRenameText: (text) => patch({ renaming: text }),
    async commitRename() {
      const text = state.get().renaming;
      if (text === undefined) return;
      patch({ renaming: undefined });
      const title = text.trim();
      await change(() => ({ title: title === "" ? null : title }));
    },
    cancelRename: () => patch({ renaming: undefined }),
    async activate() {
      const session = current();
      if (session === undefined) return;
      const result = await deps.onOpen(session);
      if (result.ok) patch({ open: false, notice: undefined });
      else patch({ notice: result.reason });
    },
  };
}
