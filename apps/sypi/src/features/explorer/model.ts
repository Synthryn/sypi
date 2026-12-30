import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { postNotice } from "../../state/notice.ts";
import { selectDraft } from "../../state/selectors.ts";
import { CHANGES_REVIEW_OPEN } from "../changes-review/ids.ts";
import { sameChanges, selectChanges, type FileChange } from "../changes/model.ts";
import { foldersAbove, repoStatus, type Repo } from "./git.ts";
import { addedRows, insideRoots } from "./roots.ts";
import { listFiles, searchRows, treeRows, type Listing, type Row } from "./tree.ts";
import { fill } from "../../text/template.ts";
import { realPath } from "../../../../../packages/protocol/src/real-path.ts";

export const EXPLORER_OPEN = "explorer.open";
const EDIT_ACTION = "panes.nvim.open";
const FOCUS_ACTION = "composer.focus";

export interface ExplorerState {
  /** The workspace folder's name. */
  readonly root: string;
  readonly rows: readonly Row[];
  /** Whether the list stopped at the row limit. */
  readonly capped: boolean;
  readonly filter: string;
  /** Index of the row the keyboard is on. */
  readonly cursor: number;
  /** The file whose actions are showing. */
  readonly selected: string | undefined;
  /** Workspace-relative path to git marker letter. */
  readonly marks: ReadonlyMap<string, string>;
  readonly dirty: ReadonlySet<string>;
  readonly inRepo: boolean;
  /** A repository whose `git status` gave no answer: no markers. */
  readonly noStatus: boolean;
  /** The typed filter has no rows yet: those shown answer an earlier one. */
  readonly pending: boolean;
  /** Files the agent edited, workspace-relative, with the path as the agent wrote it. */
  readonly agent: ReadonlyMap<string, string>;
  readonly agentDirs: ReadonlySet<string>;
}

const NO_ROOTS: readonly string[] = [];

const EMPTY: ExplorerState = {
  root: "",
  rows: [],
  capped: false,
  filter: "",
  cursor: 0,
  selected: undefined,
  marks: new Map(),
  dirty: new Set(),
  inRepo: false,
  noStatus: false,
  pending: true,
  agent: new Map(),
  agentDirs: new Set(),
};

/** The mention that attaches a file to the next message; none for a name that cannot be quoted. */
export const mentionOf = (path: string): string | undefined =>
  path.includes('"') ? undefined : /\s/u.test(path) ? `@"${path}"` : `@${path}`;

/**
 * The absolute path of a workspace-relative one when it stays inside the workspace after links are
 * followed and is not git's own folder.
 */
export function resolveInside(workspace: string, rel: string): string | undefined {
  if (
    rel === "" ||
    isAbsolute(rel) ||
    rel.split("/").some((part) => part === ".." || part === ".git")
  )
    return undefined;
  try {
    const root = realPath(workspace);
    const real = realPath(join(root, rel));
    return real === root || real.startsWith(root + sep) ? real : undefined;
  } catch {
    return undefined;
  }
}

/** The files the agent edited this session as workspace-relative paths, with the path as it wrote it. */
function agentFiles(
  changes: readonly FileChange[],
  workspace: string,
): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  for (const { path } of changes) {
    const rel = relative(workspace, resolve(workspace, path)).split(sep).join("/");
    if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) files.set(rel, path);
  }
  return files;
}

export interface Explorer {
  readonly state: Store<ExplorerState>;
  /** Whether the sheet (the `/files` overlay) is open. */
  readonly sheet: Store<boolean>;
  /** A view is on screen: it keeps the tree fresh until the returned function runs. */
  watch(): () => void;
  setFilter(filter: string): void;
  /** Puts the cursor on the row at `index`. */
  move(index: number): void;
  /** Opens or closes a folder, or selects a file. */
  activate(index: number): void;
  /** Handles a navigation key (arrows, Enter, Home, End); false when the key is not one. */
  key(name: string): boolean;
  collapseAll(): void;
  refresh(): void;
  attach(path: string): void;
  edit(path: string): void;
  review(path: string): void;
  /** Whether the review page has something for this file. */
  reviewable(path: string): boolean;
  /** Stops listening to the client and the settings. */
  stop(): void;
}

/**
 * The file tree's state. Only opened folders are read; git is asked again when a run starts or
 * ends and when the agent's edits change, and only while a view is showing the tree (otherwise
 * the next view to show it reads it fresh), so it costs nothing at rest and holds no timer.
 */
export function createExplorer(deps: {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly config: Store<SypiConfig>;
  readonly actions: ActionRegistry;
}): Explorer {
  const { client, app, config, actions } = deps;
  const state = createStore<ExplorerState>(EMPTY);
  const sheet = createStore(false);
  const open = new Set<string>();
  let watching = 0;
  let running = false;
  let again = false;
  let workspace = "";
  let roots = NO_ROOTS;
  let lastChanges: readonly FileChange[] = [];
  let lastRuns: unknown;
  // What one filter box session searches: typing more letters asks neither git nor the disk again.
  let kept: { folder: string; repo: Repo | undefined; listing: Listing } | undefined;
  let generation = 0;
  let shownFilter = "";

  const here = (): string => app.get().runtime?.workspace ?? process.cwd();
  const words = () => config.get().explorer;

  async function load(): Promise<void> {
    const ui = words();
    const folder = here();
    // A new workspace starts a new tree (the first read keeps what was asked before it).
    if (workspace !== "" && folder !== workspace) {
      open.clear();
      state.set({ ...EMPTY, root: basename(folder) });
    }
    workspace = folder;
    const filter = state.get().filter;
    const read = generation;
    const reuse = filter !== "" && kept?.folder === folder ? kept : undefined;
    const git = config.get().git.enabled && (ui.markers || ui.respectGitignore);
    const repo = reuse ? reuse.repo : git ? await repoStatus(folder) : undefined;
    const inRepo = repo !== undefined;
    let main;
    if (filter === "") main = await treeRows(folder, open, ui, inRepo);
    else {
      const listing = reuse?.listing ?? (await listFiles(folder, ui, inRepo));
      if (read === generation) kept = { folder, repo, listing };
      main = await searchRows(folder, filter, ui, inRepo, listing);
    }
    // The session's added directories follow the workspace's tree; a filter searches the workspace only.
    roots = app.get().directories ?? NO_ROOTS;
    const extra = filter === "" && roots.length > 0 ? await addedRows(roots, open, ui) : undefined;
    const tree = extra
      ? { rows: [...main.rows, ...extra.rows], capped: main.capped || extra.capped }
      : main;
    // Typed on since: the next pass answers, so old rows are never shown for new words.
    if (state.get().filter !== filter) return;
    const changes = selectChanges(client.get());
    lastChanges = changes;
    const agent = agentFiles(changes, folder);
    const before = state.get();
    // The cursor stays on the same row when it is still listed.
    const was = shownFilter === filter ? before.rows[before.cursor]?.id : undefined;
    shownFilter = filter;
    const found = was === undefined ? -1 : tree.rows.findIndex((row) => row.id === was);
    state.set({
      ...before,
      root: basename(folder),
      rows: tree.rows,
      capped: tree.capped,
      cursor: found >= 0 ? found : Math.min(before.cursor, Math.max(0, tree.rows.length - 1)),
      marks: repo?.marks ?? EMPTY.marks,
      dirty: repo?.dirty ?? EMPTY.dirty,
      inRepo,
      noStatus: repo?.unknown === true,
      pending: false,
      agent,
      agentDirs: foldersAbove(agent.keys()),
    });
  }

  /** Reads everything again, the kept file list included. */
  function refresh(): void {
    generation += 1;
    kept = undefined;
    update();
  }

  function update(): void {
    if (running) {
      again = true;
      return;
    }
    running = true;
    void (async () => {
      try {
        do {
          again = false;
          await load();
        } while (again);
      } finally {
        running = false;
      }
    })();
  }

  const stale = (): boolean => {
    const next = selectChanges(client.get());
    const runs = client.get().entities.runs;
    const moved = runs !== lastRuns || !sameChanges(next, lastChanges);
    lastRuns = runs;
    return moved;
  };
  const stops = [
    client.subscribe(() => {
      if (stale() && watching > 0) refresh();
    }),
    config.subscribe(() => {
      if (watching > 0) refresh();
    }),
    // `/cd` and project switches move the workspace under a tree that is already showing.
    app.subscribe(() => {
      if (watching > 0 && (here() !== workspace || (app.get().directories ?? NO_ROOTS) !== roots))
        refresh();
    }),
  ];

  const toggle = (id: string): void => {
    if (!open.delete(id)) open.add(id);
    refresh();
  };
  const move = (to: number): void => {
    const { rows } = state.get();
    state.set({ ...state.get(), cursor: Math.max(0, Math.min(to, rows.length - 1)) });
  };
  const rowAt = (index: number): Row | undefined => state.get().rows[index];

  function activate(index: number): void {
    const row = rowAt(index);
    if (row === undefined || row.left > 0) return;
    move(index);
    if (row.dir) toggle(row.id);
    else state.set({ ...state.get(), selected: row.id });
  }

  function key(name: string): boolean {
    const { cursor, filter } = state.get();
    const row = rowAt(cursor);
    switch (name) {
      case "ArrowDown":
        move(cursor + 1);
        return true;
      case "ArrowUp":
        move(cursor - 1);
        return true;
      case "Home":
        move(0);
        return true;
      case "End":
        move(Number.MAX_SAFE_INTEGER);
        return true;
      case "Enter":
        // The rows still belong to the last filter until the search lands.
        if (!state.get().pending) activate(cursor);
        return true;
      case "ArrowRight":
        if (filter !== "" || row === undefined || !row.dir) return false;
        if (row.open) move(cursor + 1);
        else toggle(row.id);
        return true;
      case "ArrowLeft": {
        if (filter !== "" || row === undefined) return false;
        if (row.dir && row.open) {
          toggle(row.id);
          return true;
        }
        // Out to the parent folder: the nearest row above that is one level shallower.
        const rows = state.get().rows;
        for (let at = cursor - 1; at >= 0; at--) {
          if ((rows[at]?.depth ?? 0) < row.depth) {
            move(at);
            break;
          }
        }
        return true;
      }
      default:
        return false;
    }
  }

  const refuse = (path: string): void => postNotice(client, fill(words().gone, { path }));

  return {
    state,
    sheet,
    watch() {
      watching += 1;
      if (watching === 1) {
        lastRuns = client.get().entities.runs;
        refresh();
      }
      return () => void (watching -= 1);
    },
    setFilter(filter) {
      // The listed rows are the old filter's until the next pass lands, cleared or not.
      state.set({ ...state.get(), filter, cursor: 0, pending: true });
      if (filter === "") refresh();
      else update();
    },
    move,
    activate,
    key,
    collapseAll() {
      open.clear();
      refresh();
    },
    refresh,
    attach(path) {
      const mention = mentionOf(path);
      const sessionId = client.get().activeSessionId;
      if (
        mention === undefined ||
        sessionId === undefined ||
        (resolveInside(here(), path) ?? insideRoots(roots, path)) === undefined
      )
        return refuse(path);
      const draft = selectDraft(client.get(), sessionId);
      const gap = draft === "" || /\s$/u.test(draft) ? "" : " ";
      client.setDraft(sessionId, `${draft}${gap}${mention} `);
      sheet.set(false);
      if (actions.get(FOCUS_ACTION) !== undefined) void actions.run(FOCUS_ACTION);
      postNotice(client, fill(words().attached, { path }));
    },
    edit(path) {
      if ((resolveInside(here(), path) ?? insideRoots(roots, path)) === undefined)
        return refuse(path);
      void (async () => {
        const result =
          actions.get(EDIT_ACTION) === undefined
            ? ({ ok: false, reason: words().noEditor } as const)
            : await actions.run(EDIT_ACTION, path);
        if (result.ok) sheet.set(false);
        else postNotice(client, result.reason);
      })();
    },
    review(path) {
      const written = state.get().agent.get(path);
      if (written === undefined) return;
      sheet.set(false);
      void actions.run(CHANGES_REVIEW_OPEN, written);
    },
    reviewable: (path) =>
      state.get().agent.has(path) && actions.get(CHANGES_REVIEW_OPEN) !== undefined,
    stop() {
      for (const stop of stops) stop();
    },
  };
}
