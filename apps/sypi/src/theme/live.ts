import { mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SypiConfig } from "../config/schema.ts";
import type { Store } from "../state/create-store.ts";
import { pollShared } from "../state/frame.ts";
import { buildCatalog, type ThemeCatalog } from "./registry.ts";
import { loadIconPacks } from "./icons/load.ts";
import { loadUserThemes } from "./spec.ts";
import { builtinThemes } from "./themes/builtin.ts";
import type { ThemeSpec } from "./tokens.ts";

export interface LiveCatalog extends ThemeCatalog {
  subscribe(listener: () => void): () => void;
}

export interface ThemeWatch {
  readonly catalog: LiveCatalog;
  stop(): void;
}

const ICON_PACKS_FOLDER = "icons";

/** Changes when a theme or icon pack file is added, removed or rewritten. */
function folderStamp(directory: string): string {
  return `${jsonStamp(directory)}#${jsonStamp(join(directory, ICON_PACKS_FOLDER))}`;
}

function jsonStamp(directory: string): string {
  let names: string[];
  try {
    names = readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .toSorted();
  } catch {
    return "missing";
  }
  return names
    .map((name) => {
      try {
        const stat = statSync(join(directory, name));
        return `${name}:${stat.size}:${stat.mtimeMs}:${stat.ino}`;
      } catch {
        return `${name}:gone`;
      }
    })
    .join("|");
}

/**
 * The catalog of `builtin` plus the themes in `directory()`, reloaded within `pollMs` of any change
 * to the folder (polled like the settings files: watcher events are unreliable on a loaded Mac).
 */
export function watchThemes(options: {
  readonly builtin: readonly ThemeSpec[];
  readonly directory: () => string;
  readonly initial: ThemeCatalog;
  readonly pollMs?: number;
}): ThemeWatch {
  let builtin = options.builtin;
  let current = options.initial;
  let stamp = folderStamp(options.directory());
  let loading = false;
  let stopped = false;
  const listeners = new Set<() => void>();
  const refresh = async (): Promise<void> => {
    loading = true;
    try {
      const directory = options.directory();
      stamp = folderStamp(directory);
      const user = await loadUserThemes(directory); // reports a bad file; it cannot throw
      if (stopped) return;
      const icons = await loadIconPacks(join(directory, ICON_PACKS_FOLDER));
      if (stopped) return;
      current = buildCatalog(
        builtin,
        user.specs,
        [...user.problems, ...icons.problems],
        icons.packs,
      );
      for (const listener of listeners) listener();
    } finally {
      loading = false;
    }
  };
  const stopPolling = pollShared(() => {
    if (!loading && !stopped && folderStamp(options.directory()) !== stamp) void refresh();
  }, options.pollMs);
  const catalog: LiveCatalog = {
    get themes() {
      return current.themes;
    },
    get problems() {
      return current.problems;
    },
    get iconPacks() {
      return current.iconPacks;
    },
    get userIds() {
      return current.userIds;
    },
    get: (id) => current.get(id),
    replaceBuiltin(spec) {
      if (stopped) return;
      builtin = builtin.map((known) => (known.id === spec.id ? spec : known));
      if (!loading) void refresh(); // a load under way builds with the new list
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    catalog,
    stop() {
      stopped = true;
      stopPolling();
      listeners.clear();
    },
  };
}

/** Tells the runtime where the user themes live, for plugins that draw in a user theme. */
export function publishThemesDirectory(stateDirectory: string, directory: string): void {
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const file = join(stateDirectory, "user-themes.json");
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ directory }), { mode: 0o600 });
  renameSync(temporary, file);
}

/**
 * The live catalog over the user themes folder named by `config`. With a `stateDirectory` the
 * folder is also recorded there (now and whenever it changes) for the runtime to hand on.
 */
export function followThemeFolder(options: {
  readonly initial: ThemeCatalog;
  readonly config: Store<SypiConfig>;
  /** Undefined when the runtime is someone else's (`--connect`): nothing is written into its folder. */
  readonly stateDirectory?: string | undefined;
}): ThemeWatch {
  const folder = (): string => options.config.get().theme.directory;
  const watch = watchThemes({
    builtin: builtinThemes(),
    directory: folder,
    initial: options.initial,
  });
  let published = folder();
  const { stateDirectory } = options;
  const stopPublishing =
    stateDirectory === undefined
      ? () => undefined
      : options.config.subscribe(() => {
          if (folder() === published) return;
          published = folder();
          publishThemesDirectory(stateDirectory, published);
        });
  return {
    catalog: watch.catalog,
    stop() {
      stopPublishing();
      watch.stop();
    },
  };
}
