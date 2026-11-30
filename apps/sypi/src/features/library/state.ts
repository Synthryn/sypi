import { sessionTitleKey } from "../../../../../packages/protocol/src/session-catalog.ts";
import type { LibraryConfig } from "../../config/domains/library.ts";
import type {
  ControlResult,
  LibraryChange,
  LibraryControl,
  LibrarySession,
} from "../../runtime/control.ts";
import type { SessionForkLink } from "../../runtime/fork-control.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../session-commands/model.ts";
import { changeEach } from "./bulk.ts";
import { parseFilter, remoteKey } from "./filter.ts";
import type { SavedItem, SavedView } from "./recorded.ts";
import { createSaved } from "./saved.ts";
import { arrange, loadForks, type Arranged } from "./order.ts";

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
  /** Ids of the sessions marked for a change to several at once. */
  readonly marked: ReadonlySet<string>;
  /** The saved admission browser or saved-message search while one is open. */
  readonly saved: SavedView | undefined;
  /** Sessions the runtime found under the profile and state words of the search; see `matchingFor`. */
  readonly matching: ReadonlySet<string> | undefined;
  /** The profile and state words `matching` answers; a different search makes it stale. */
  readonly matchingFor: string | undefined;
  /** The runtime is still answering the profile and state words. */
  readonly filtering: boolean;
  /** Where each forked session came from, by session id. */
  readonly forks: ReadonlyMap<string, SessionForkLink>;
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
  /** Marks or unmarks the selected session for a change to several. */
  toggleMark(): void;
  /** Marks every listed session, or clears the marks when they all are. */
  markAll(): void;
  /** Lists the saved admissions of the selected session. */
  openAdmissions(): Promise<void>;
  /** Starts searching the saved messages of every session. */
  startSearch(): void;
  /** Shows or hides the selected saved admission's metadata. */
  previewSaved(): Promise<void>;
  /** Reads the next page of the saved list. */
  moreSaved(): Promise<void>;
  /** Leaves the saved list for the sessions. */
  back(): void;
  /** What the saved view is called. */
  savedHeading(): string;
  /** How many listed ancestors the session has: its indent. */
  depthOf(id: string): number;
}

const VIEWS: readonly LibraryView[] = ["active", "archived", "all"];

export function createLibrary(deps: {
  readonly control: () => LibraryControl | undefined;
  readonly config: () => LibraryConfig;
  /** Opens a session; a refusal keeps the library open with the reason. */
  readonly onOpen: (session: LibrarySession) => Promise<ControlResult>;
  /** Shows one saved admission's messages in place of the live transcript, read-only. */
  readonly onShow: (item: SavedItem, title: string) => Promise<ControlResult>;
  /** Where the forked sessions came from. */
  readonly forks: () => Promise<readonly SessionForkLink[]>;
  /** Whether a fork is listed under the session it was forked from. */
  readonly nest: () => boolean;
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
    marked: new Set(),
    saved: undefined,
    matching: undefined,
    matchingFor: undefined,
    filtering: false,
    forks: new Map(),
  });
  const patch = (next: Partial<LibraryState>): void => state.set((s) => ({ ...s, ...next }));
  const titleOf = (session: LibrarySession): string => session.title ?? deps.config().untitled;

  // One sort per change of the inputs: moving the selection reuses it.
  let cache: ({ key: readonly unknown[] } & Arranged) | undefined;
  const visible = (s: LibraryState = state.get()): readonly LibrarySession[] => {
    const key = [
      s.sessions,
      s.query,
      s.order,
      s.view,
      deps.config().untitled,
      s.matching,
      s.matchingFor,
      deps.config().filterProfile,
      deps.config().filterState,
      deps.config().filterPinned,
      s.forks,
      deps.nest(),
    ];
    if (cache !== undefined && key.every((part, at) => part === cache?.key[at])) return cache.rows;
    const filter = parseFilter(s.query, deps.config());
    const remote = remoteKey(filter);
    const query = sessionTitleKey(filter.text);
    const shown = s.sessions.filter(
      (session) =>
        (s.view === "all" || session.archived === (s.view === "archived")) &&
        (!filter.pinned || session.pinned) &&
        (remote === undefined || (s.matchingFor === remote && s.matching?.has(session.id))) &&
        (query === "" ||
          sessionTitleKey(titleOf(session)).includes(query) ||
          session.id.includes(query)),
    );
    cache = { key, ...arrange(shown, s.order, titleOf, deps.nest() ? s.forks : undefined) };
    return cache.rows;
  };
  /** Keeps the selection and the marks on listed sessions, the selection on the first when it fell out. */
  const reselect = (): void => {
    const list = visible();
    const { selected, marked } = state.get();
    if (!list.some((session) => session.id === selected)) patch({ selected: list[0]?.id });
    const listed = new Set(list.map((session) => session.id));
    if ([...marked].some((id) => !listed.has(id))) {
      patch({ marked: new Set([...marked].filter((id) => listed.has(id))) });
    }
  };
  const current = (): LibrarySession | undefined =>
    state.get().sessions.find((session) => session.id === state.get().selected);
  /** Bumped when the library opens or closes: a change still on its way then lands nowhere. */
  let epoch = 0;

  /** The marked sessions, in list order; the selected one when none is marked. */
  const targets = (): readonly LibrarySession[] => {
    const { marked } = state.get();
    if (marked.size === 0) {
      const one = current();
      return one === undefined ? [] : [one];
    }
    return visible().filter((session) => marked.has(session.id));
  };

  async function change(
    edit: (targets: readonly LibrarySession[]) => LibraryChange,
  ): Promise<void> {
    const control = deps.control();
    const chosen = targets();
    if (chosen.length === 0 || control === undefined) return;
    const several = state.get().marked.size > 0;
    const mine = epoch;
    const wanted = edit(chosen);
    const done = await changeEach(
      control,
      chosen,
      () => wanted,
      () => mine === epoch,
    );
    if (mine !== epoch) return;
    const ui = deps.config();
    const first = done.failed[0];
    const notice =
      first === undefined
        ? undefined
        : several
          ? `${fill(ui.bulkResult, { done: done.updated.size, failed: done.failed.length })}  ${fill(
              ui.bulkFailure,
              { title: titleOf(first.session), reason: first.reason },
            )}`
          : first.reason;
    state.set((s) => ({
      ...s,
      notice,
      sessions: s.sessions.map((item) => done.updated.get(item.id) ?? item),
      // Only what did not change stays marked, so the next change is for the rest.
      marked: several ? new Set(done.failed.map((failure) => failure.session.id)) : s.marked,
    }));
    if (done.failed.length > 0 && several) {
      // The refused ones changed elsewhere; read what is current before they are tried again.
      const fresh = await control.list().catch(() => undefined);
      if (mine === epoch && fresh !== undefined) patch({ sessions: fresh });
    }
    reselect();
  }

  /** Asks the runtime for the sessions under the search's profile and state words. */
  let matchTicket = 0;
  async function syncMatching(): Promise<void> {
    const filter = parseFilter(state.get().query, deps.config());
    const remote = remoteKey(filter);
    if (remote === state.get().matchingFor) return;
    const mine = ++matchTicket;
    if (remote === undefined) {
      patch({ matching: undefined, matchingFor: undefined, filtering: false });
      return;
    }
    patch({ matching: undefined, matchingFor: remote, filtering: true });
    const recorded = deps.control()?.recorded;
    try {
      if (recorded === undefined) throw new Error("this runtime cannot filter saved sessions");
      const ids = await recorded.matching({
        profileId: filter.profileId ?? null,
        state: filter.state ?? null,
      });
      if (mine === matchTicket) patch({ matching: ids, filtering: false });
    } catch (error) {
      if (mine !== matchTicket) return;
      const text = error instanceof Error ? error.message : String(error);
      patch({
        matching: new Set(),
        filtering: false,
        notice: fill(deps.config().filterFailed, { reason: text }),
      });
    }
    reselect();
  }

  const saved = createSaved({
    view: () => state.get().saved,
    set: (view) => patch({ saved: view }),
    recorded: () => deps.control()?.recorded,
    config: deps.config,
    sessions: () => state.get().sessions,
    selectedSession: current,
    async show(item, title) {
      const result = await deps.onShow(item, title);
      if (result.ok) {
        const listed = state.get().sessions.some((session) => session.id === item.sessionId);
        patch({
          open: false,
          saved: undefined,
          notice: undefined,
          ...(listed ? { selected: item.sessionId } : {}),
        });
      }
      return result;
    },
  });

  return {
    state,
    visible,
    async open() {
      const config = deps.config();
      epoch++;
      matchTicket++;
      saved.close();
      patch({
        open: true,
        query: "",
        order: config.order,
        view: config.view,
        renaming: undefined,
        notice: undefined,
        marked: new Set(),
        matching: undefined,
        matchingFor: undefined,
        filtering: false,
      });
      const control = deps.control();
      if (control === undefined) {
        patch({ status: "unavailable", sessions: [] });
        return;
      }
      patch({ status: "loading" });
      try {
        patch({
          status: "ready",
          sessions: await control.list(),
          forks: await loadForks(deps.forks),
        });
      } catch (error) {
        patch({ status: "ready", notice: error instanceof Error ? error.message : String(error) });
      }
      reselect();
    },
    close() {
      epoch++;
      saved.close();
      patch({ open: false, renaming: undefined, marked: new Set() });
    },
    setQuery(query) {
      if (state.get().saved?.kind === "messages") {
        void saved.setQuery(query);
        return;
      }
      patch({ query, notice: undefined });
      reselect();
      void syncMatching();
    },
    move(delta) {
      if (state.get().saved !== undefined) {
        void saved.move(delta);
        return;
      }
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
    // One answer for the whole set: they all get pinned unless they all already are.
    togglePin: () => change((chosen) => ({ pinned: !chosen.every((session) => session.pinned) })),
    toggleArchive: () =>
      change((chosen) => ({ archived: !chosen.every((session) => session.archived) })),
    startRename() {
      const session = current();
      const several = state.get().marked.size > 0;
      if (session !== undefined) {
        patch({ renaming: several ? "" : (session.title ?? ""), notice: undefined });
      }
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
    toggleMark() {
      const session = current();
      if (session === undefined) return;
      const marked = new Set(state.get().marked);
      if (!marked.delete(session.id)) marked.add(session.id);
      patch({ marked });
    },
    markAll() {
      const list = visible();
      const { marked } = state.get();
      const all = list.length > 0 && list.every((session) => marked.has(session.id));
      patch({ marked: all ? new Set() : new Set(list.map((session) => session.id)) });
    },
    openAdmissions: () => saved.admissions(),
    startSearch: () => saved.startSearch(),
    previewSaved: () => saved.preview(),
    moreSaved: () => saved.more(),
    back: () => saved.close(),
    savedHeading: () => saved.heading(),
    depthOf: (id) => cache?.depth.get(id) ?? 0,
    async activate() {
      if (state.get().saved !== undefined) {
        await saved.open();
        return;
      }
      const session = current();
      if (session === undefined) return;
      const result = await deps.onOpen(session);
      if (result.ok) patch({ open: false, notice: undefined });
      else patch({ notice: result.reason });
    },
  };
}
