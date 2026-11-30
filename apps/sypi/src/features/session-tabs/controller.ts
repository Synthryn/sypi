import type { ActionRegistry, ActionResult } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { SESSION_NEW, SESSION_RESUME } from "../library/index.tsx";
import { showToast } from "../toasts/hub.ts";
import {
  addTab,
  decodeTabs,
  EMPTY_TABS,
  firstRequest,
  isTabSession,
  moveTab,
  neighbour,
  type Tab,
  type TabsState,
} from "./model.ts";

/** Where the open tabs are kept between runs. */
export interface TabsStorage {
  read(): string | undefined;
  write(text: string): void;
}

export interface TabsDeps {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
  readonly config: Store<SypiConfig>;
  readonly storage?: TabsStorage | undefined;
}

export interface Tabs {
  readonly state: Store<TabsState>;
  /** Shows the session of tab `id` through the session switch path (a refusal leaves everything as it was). */
  switchTo(id: string): Promise<ActionResult>;
  /** The tab at 1-based `position`. */
  goto(position: number): Promise<ActionResult>;
  /** The tab `step` places from the shown one, wrapping round. */
  step(step: number): Promise<ActionResult>;
  /** Closes the tab (the shown one by default); its session stays in the library. */
  close(id?: string): Promise<ActionResult>;
  /** Moves the shown tab `delta` places. */
  move(delta: number): void;
  /** Starts a new session in a new tab. */
  create(): Promise<ActionResult>;
  /** Scrolls the strip so `first` is the first tab drawn. */
  scroll(first: number): void;
  dispose(): void;
}

const OK: ActionResult = { ok: true };

/**
 * The open sessions as tabs. A session becomes a tab when it is shown; tabs outlive the session
 * being shown, persist across restarts (by setting) and carry the news about background sessions:
 * a run that ended, an approval or question waiting.
 */
export function createTabs({ client, app, actions, config, storage }: TabsDeps): Tabs {
  const settings = () => config.get().sessionTabs;
  const restored = settings().restore ? decodeTabs(storage?.read(), settings().maxTabs) : [];
  const state = createStore<TabsState>({ ...EMPTY_TABS, tabs: restored });
  const active = (): string | undefined => client.get().activeSessionId;

  let written = state.get().tabs;
  const stopSaving = state.subscribe(() => {
    const { tabs } = state.get();
    if (tabs === written) return;
    written = tabs;
    if (settings().restore) storage?.write(JSON.stringify({ tabs }));
  });

  const running = (id: string): boolean =>
    Object.values(client.get().entities.runs).some(
      (run) => run.sessionId === id && run.status === "running",
    );

  let lastActive: string | undefined;
  let lastRuns: unknown;
  const settled = new Set<string>();
  let primed = false;
  const sync = (): void => {
    const view = client.get();
    const { entities } = view;
    const shown = view.activeSessionId;
    let next = state.get();
    if (shown !== lastActive) {
      lastActive = shown;
      next = { ...next, follow: true };
    }
    if (shown !== undefined && isTabSession(shown) && !next.tabs.some((tab) => tab.id === shown)) {
      const fresh: Tab = { id: shown, title: "", label: "" };
      const kept = (id: string): boolean => id === shown || running(id);
      next = { ...next, tabs: addTab(next.tabs, fresh, settings().maxTabs, kept) };
    }
    const renamed = next.tabs.map((tab) => {
      const label = entities.sessions[tab.id]?.title ?? tab.label;
      const title = tab.title === "" ? firstRequest(view, tab.id) : tab.title;
      return label === tab.label && title === tab.title ? tab : { ...tab, label, title };
    });
    if (renamed.some((tab, at) => tab !== next.tabs[at])) next = { ...next, tabs: renamed };
    let { unread } = next;
    if (entities.runs !== lastRuns) {
      lastRuns = entities.runs;
      for (const run of Object.values(entities.runs)) {
        if (run.status === "running" || settled.has(run.id)) continue;
        settled.add(run.id);
        const open = next.tabs.some((tab) => tab.id === run.sessionId);
        if (primed && open && run.status !== "cancelled" && run.sessionId !== shown) {
          unread = { ...unread, [run.sessionId]: run.status === "failed" ? "failed" : "done" };
        }
      }
    }
    primed = true;
    if (shown !== undefined && shown in unread) {
      const { [shown]: _seen, ...rest } = unread;
      unread = rest;
    }
    if (unread !== next.unread) next = { ...next, unread };
    state.set(next);
  };
  sync();
  const stopSync = client.subscribe(sync);

  const switchTo = async (id: string): Promise<ActionResult> => {
    if (id === active()) return OK;
    if (actions.get(SESSION_RESUME) === undefined) {
      client.switchSession(id);
      return OK;
    }
    return await actions.run(SESSION_RESUME, id);
  };

  const shownIndex = (): number => state.get().tabs.findIndex((tab) => tab.id === active());

  return {
    state,
    switchTo,
    async goto(position) {
      const tab = state.get().tabs[position - 1];
      return tab === undefined
        ? { ok: false, reason: `no tab ${position}` }
        : await switchTo(tab.id);
    },
    async step(step) {
      const tab = neighbour(state.get().tabs, active(), step);
      return tab === undefined ? OK : await switchTo(tab.id);
    },
    async close(id = active()) {
      const { tabs } = state.get();
      const at = tabs.findIndex((tab) => tab.id === id);
      if (id === undefined || at < 0) return { ok: false, reason: "no such tab" };
      if (tabs.length <= 1) {
        const text = settings().lastTab;
        if (text !== "") showToast(app, { tone: "info", text });
        return { ok: false, reason: text };
      }
      if (id === active()) {
        const target = tabs[at + 1] ?? tabs[at - 1];
        const moved = target === undefined ? OK : await switchTo(target.id);
        if (!moved.ok) return moved;
      }
      state.set((now) => {
        const { [id]: _closed, ...unread } = now.unread;
        const left = now.tabs.filter((tab) => tab.id !== id);
        return {
          ...now,
          tabs: left,
          unread,
          first: Math.min(now.first, Math.max(0, left.length - 1)),
        };
      });
      return OK;
    },
    move(delta) {
      const id = active();
      if (id === undefined || shownIndex() < 0) return;
      state.set((now) => ({ ...now, tabs: moveTab(now.tabs, id, delta), follow: true }));
    },
    async create() {
      return await actions.run(SESSION_NEW);
    },
    scroll: (first) => state.set((now) => ({ ...now, first, follow: false })),
    dispose() {
      stopSync();
      stopSaving();
    },
  };
}
