import { accessSync, constants, statSync } from "node:fs";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";
import type { ActionRegistry, ActionResult } from "../../actions/registry.ts";
import type { PaneKind, PanesConfig } from "../../config/domains/panes.ts";
import type { Mux } from "../multiplexers/service.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { cardKind, filePathOf, parseCall } from "../tool-cards/model.ts";
import { fill } from "../../text/template.ts";
import { announcePaneExit } from "../notifications/pane-exits.ts";
import { builtinProgram, kindConfig, type PaneProgram } from "./programs.ts";

interface PaneExit {
  readonly code: number | null;
  readonly signal: number | null;
}

/** One open pane: the program it runs and how it ended. */
export interface PaneInstance {
  /** `lazygit`, `nvim` or `nvim:<path>`: opening the same one again focuses it. */
  readonly id: string;
  /** A built-in kind (`lazygit`, `nvim`) or one a package declared. */
  readonly kind: string;
  /** The package that opened it: only it may close or restart the pane, and turning it off ends the pane. */
  readonly owner: string;
  /** Whether the owner got the built-in programs; a restart keeps it. */
  readonly builtin: boolean;
  /** The file an nvim pane opened. */
  readonly path: string | undefined;
  readonly title: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** Counts launches of this id, so a reopened pane starts a fresh child. */
  readonly run: number;
  /** Set instead of running anything when the executable cannot be found. */
  readonly unavailable: string | undefined;
  readonly exit: PaneExit | undefined;
}

interface PaneState {
  readonly panes: readonly PaneInstance[];
  readonly active: string | undefined;
  /** Bumps whenever a pane should take focus. */
  readonly focusSeq: number;
}

/** The package opening a pane; `builtin` gives it the built-in `lazygit` and `nvim` programs. */
export interface PaneOwner {
  readonly id: string;
  readonly builtin: boolean;
}
export const PANES_FULLSCREEN = "panes.fullscreen";
export const PANES_LAZYGIT = "panes.lazygit.open";
export const PANES_NVIM = "panes.nvim.open";
export const PANES_NEXT = "panes.next";
export const PANES_CLOSE = "panes.close";
export const PANES_RESTART = "panes.restart";
export const PANE_ESCAPE = "pane.escape";
const COMPOSER_FOCUS = "composer.focus";

/** Windows starts a program named without its ending; a script (`.cmd`) needs a shell, so it does not count. */
const ENDINGS = process.platform === "win32" ? ["", ".exe", ".com"] : [""];

/** `PATH` lookup (or the path itself when it has a slash) of an executable file. */
export function findExecutable(command: string, cwd: string, path = process.env["PATH"]): boolean {
  const isPath = basename(command) !== command;
  const candidates = isPath
    ? [resolve(cwd, command)]
    : (path ?? "")
        .split(delimiter)
        .filter((dir) => dir !== "")
        .map((dir) => join(isAbsolute(dir) ? dir : resolve(cwd, dir), command));
  return candidates
    .flatMap((file) => ENDINGS.map((ending) => file + ending))
    .some((file) => {
      try {
        accessSync(file, constants.X_OK);
        return statSync(file).isFile();
      } catch {
        return false;
      }
    });
}

export interface PaneHost {
  readonly store: Store<PaneState>;
  /**
   * `line` puts Neovim's cursor there when it starts on `path`. `owner` is the package opening it;
   * only one marked `builtin` gets the built-in programs. A multiplexer pane resolves asynchronously.
   */
  open(
    kind: string,
    path: string | undefined,
    line: number | undefined,
    owner: PaneOwner,
  ): ActionResult | Promise<ActionResult>;
  close(id: string): void;
  /** Runs an exited pane's program again in the same tab. */
  restart(id: string): void;
  closeAll(): void;
  /** Closes every pane this package opened, ending their programs. */
  closeOwner(owner: string): void;
  /** Puts the pane in front without giving it the focus. */
  show(id: string): void;
  /** Puts the pane in front and gives it the focus. */
  activate(id: string): void;
  next(): void;
  exited(id: string, run: number, exit: PaneExit): void;
  /** Gives focus back to the composer, leaving full screen first (the composer is hidden under it). */
  leave(): void;
  toggleFullscreen(): void;
}

const EMPTY: PaneState = { panes: [], active: undefined, focusSeq: 0 };

/** The file the latest read, edit or write call of the active session is about. */
export function currentFile(client: ClientStore): string | undefined {
  const state = client.get();
  const session = state.entities.sessions[state.activeSessionId ?? ""];
  for (const messageId of session?.messageIds.toReversed() ?? []) {
    for (const id of state.entities.messages[messageId]?.toolCallIds.toReversed() ?? []) {
      const call = state.entities.toolCalls[id];
      if (call === undefined) continue;
      const path = filePathOf(cardKind(call), parseCall(call.name, call.input));
      if (path !== "") return path;
    }
  }
  return undefined;
}

/** What a pane runs: a command with arguments in a folder, under a tab title. */
export interface Launch {
  readonly command: string;
  readonly args: string[];
  readonly cwd: string;
  readonly title: string;
}

/** What a built-in pane runs: its settings' command, arguments, folder and tab title. */
export const launchOf = (
  panes: PanesConfig,
  workspace: string,
  kind: PaneKind,
  path?: string,
  line?: number,
): Launch => launchFrom(builtinProgram(panes, kind), workspace, kind, path, line);

function launchFrom(
  cfg: PaneProgram,
  workspace: string,
  kind: string,
  path?: string,
  line?: number,
): Launch {
  const title = fill(cfg.title, { path: path === undefined ? "" : basename(path) }).trim();
  return {
    command: cfg.command,
    args: [
      ...cfg.args,
      ...(path === undefined ? [] : [...(line === undefined ? [] : [`+${line}`]), path]),
    ],
    cwd: cfg.cwd === "" ? workspace : resolve(workspace, cfg.cwd),
    title: title === "" ? kind : title,
  };
}

export function createPaneHost(deps: {
  readonly mux?: Mux;
  readonly app: AppStore;
  readonly config: Store<SypiConfig>;
  readonly actions: ActionRegistry;
}): PaneHost {
  const { app, config, actions, mux } = deps;
  const store = createStore<PaneState>(EMPTY);
  const fullscreen = (on: boolean): void =>
    app.set((state) => (state.paneFullscreen === on ? state : { ...state, paneFullscreen: on }));
  const focus = (): void => store.set((state) => ({ ...state, focusSeq: state.focusSeq + 1 }));
  const runs = new Map<string, number>();
  // The composer registers it while it is drawn; there is nothing to focus without it.
  const focusComposer = (): void => void actions.get(COMPOSER_FOCUS)?.run();
  const zen = (): boolean => config.get().ui.mode !== "full";
  const closeActive = (): void => {
    const { active } = store.get();
    if (active !== undefined) host.close(active);
  };

  const embed = (
    kind: string,
    owner: PaneOwner,
    path: string | undefined,
    id: string,
    launch: Launch,
    unavailable?: string,
  ): ActionResult => {
    const known = store.get().panes.find((pane) => pane.id === id);
    if (known !== undefined && known.exit === undefined && known.unavailable === undefined) {
      store.set((state) => ({ ...state, active: id, focusSeq: state.focusSeq + 1 }));
      return { ok: true };
    }
    const run = (runs.get(id) ?? 0) + 1;
    runs.set(id, run);
    const pane: PaneInstance = {
      id,
      kind,
      owner: owner.id,
      builtin: owner.builtin,
      path,
      ...launch,
      run,
      unavailable,
      exit: undefined,
    };
    // Zen has no sidebar to open beside: a pane always covers the conversation.
    const { panes, ui } = config.get();
    if (store.get().panes.length === 0) fullscreen(panes.fullscreen || ui.mode !== "full");
    store.set((state) => ({
      panes: [...state.panes.filter((other) => other.id !== id), pane],
      active: id,
      focusSeq: state.focusSeq + 1,
    }));
    return unavailable === undefined ? { ok: true } : { ok: false, reason: unavailable };
  };

  const host: PaneHost = {
    store,
    open(kind, path, line, owner) {
      const { panes, environment } = config.get();
      const cfg = kindConfig(panes, kind, owner.builtin);
      // The program is the person's setting; a kind they never set up runs nothing.
      if (cfg === undefined)
        return { ok: false, reason: `No program is set for "${kind}"; add it to panes.programs.` };
      const workspace = app.get().runtime?.workspace ?? process.cwd();
      const launch = launchFrom(cfg, workspace, kind, path, line);
      const { cwd } = launch;
      // Two packages may declare the same kind; each gets its own tab.
      const tab = owner.builtin ? kind : `${owner.id}/${kind}`;
      const id = path === undefined ? tab : `${tab}:${path}`;
      const route = mux?.route(environment.multiplexers.panes);
      const missing = findExecutable(cfg.command, cwd)
        ? undefined
        : `${fill(panes.unavailable, { command: cfg.command })} ${cfg.installHint}`.trim();
      if (route?.kind === "refused") return { ok: false, reason: route.reason };
      if (mux !== undefined && route?.kind === "native" && missing === undefined) {
        return mux.open(launch).then(
          (): ActionResult => ({ ok: true }),
          (error: unknown): ActionResult | Promise<ActionResult> =>
            // auto falls back to the embedded pane; on reports what went wrong
            environment.multiplexers.panes === "on"
              ? { ok: false, reason: error instanceof Error ? error.message : String(error) }
              : embed(kind, owner, path, id, launch),
        );
      }
      return embed(kind, owner, path, id, launch, missing);
    },
    close(id) {
      const state = store.get();
      const left = state.panes.filter((pane) => pane.id !== id);
      if (left.length === state.panes.length) return;
      if (left.length === 0) fullscreen(false);
      store.set({
        panes: left,
        active: state.active === id ? left.at(-1)?.id : state.active,
        focusSeq: state.focusSeq,
      });
      if (left.length > 0 && state.active === id) focus();
      else if (state.active === id) focusComposer();
    },
    closeAll() {
      if (store.get().panes.length === 0) return;
      fullscreen(false);
      store.set((state) => ({ ...EMPTY, focusSeq: state.focusSeq }));
    },
    closeOwner(owner) {
      for (const pane of store.get().panes) if (pane.owner === owner) host.close(pane.id);
    },
    show(id) {
      store.set((state) =>
        state.active === id || !state.panes.some((pane) => pane.id === id)
          ? state
          : { ...state, active: id },
      );
    },
    activate(id) {
      if (!store.get().panes.some((pane) => pane.id === id)) return;
      host.show(id);
      focus();
    },
    next() {
      const { panes, active } = store.get();
      const at = panes.findIndex((pane) => pane.id === active);
      const target = panes[(at + 1) % Math.max(1, panes.length)];
      if (target !== undefined) host.activate(target.id);
    },
    restart(id) {
      const pane = store.get().panes.find((other) => other.id === id);
      if (pane?.exit !== undefined)
        void host.open(pane.kind, pane.path, undefined, { id: pane.owner, builtin: pane.builtin });
    },
    exited(id, run, exit) {
      const current = store.get().panes.find((pane) => pane.id === id);
      if (current?.run !== run) return;
      announcePaneExit(app, exit);
      const { onExit } = config.get().panes;
      if (onExit === "close" || (onExit === "closeOnSuccess" && exit.code === 0)) {
        host.close(id);
        return;
      }
      store.set((state) => ({
        ...state,
        panes: state.panes.map((pane) =>
          pane.id === id && pane.run === run ? { ...pane, exit } : pane,
        ),
      }));
      // The dead surface still holds keyboard focus; hand it back so shortcuts work. Zen has
      // no beside-the-conversation state to hand back to: the exit bar stays until the person closes it.
      if (store.get().active === id && !zen()) host.leave();
    },
    leave() {
      if (zen()) {
        closeActive();
        setTimeout(() => focusComposer(), 50);
      } else if (app.get().paneFullscreen === true) {
        fullscreen(false);
        // The composer was hidden under the pane; it needs a frame to be placed before it can focus.
        setTimeout(() => focusComposer(), 50);
      } else focusComposer();
    },
    toggleFullscreen() {
      if (store.get().panes.length === 0) return;
      // Zen has no split to dock into: leaving full screen is leaving the pane.
      if (zen()) closeActive();
      else fullscreen(app.get().paneFullscreen !== true);
    },
  };
  return host;
}
