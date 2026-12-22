import { watch, type FSWatcher } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PromptsConfig } from "../../config/domains/prompts.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import {
  loadTemplates,
  serializeTemplate,
  TEMPLATE_NAME,
  type PromptTemplate,
} from "./templates.ts";
import { fill } from "../../text/template.ts";

type Source = PromptTemplate["source"];

/** The prompt being written: a new one, or an existing one under edit. */
export interface Edit {
  readonly original: PromptTemplate | undefined;
  readonly scope: Source;
  readonly name: string;
  readonly description: string;
  readonly hint: string;
  /** Front matter the editor does not show, kept as the file has it. */
  readonly model: string;
  readonly effort: string;
  readonly body: string;
}

export interface LibraryState {
  readonly open: boolean;
  readonly list: readonly PromptTemplate[];
  readonly query: string;
  readonly at: number;
  readonly edit: Edit | undefined;
  /** The path of the prompt whose deletion waits for a yes. */
  readonly confirming: string | undefined;
  readonly error: string | undefined;
}

const CLOSED: LibraryState = {
  open: false,
  list: [],
  query: "",
  at: 0,
  edit: undefined,
  confirming: undefined,
  error: undefined,
};

/** Only the user's own prompts count: a foreign one of the same name is shadowed, not a clash. */
const own = (list: readonly PromptTemplate[], name: string, scope: Source): boolean =>
  list.some((t) => t.foreign === undefined && t.name === name && t.source === scope);

/** The prompts matching the words of `query` in their name, description or text. */
export function filterTemplates(list: readonly PromptTemplate[], query: string) {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  return list.filter((t) => {
    const hay = `${t.name} ${t.description} ${t.arguments} ${t.body}`.toLowerCase();
    return words.every((word) => hay.includes(word));
  });
}

/**
 * The saved prompts of both folders, kept current: a change under either folder reloads the list
 * (no timers; a burst of events is folded into one more read), and the manager's create, edit,
 * duplicate and delete write the files and reload.
 */
export function createLibrary(deps: {
  readonly config: () => PromptsConfig;
  /** The project folder resolved against the workspace; undefined when there is none. */
  readonly projectDir: () => string | undefined;
  /** Where other setups' prompt folders are read from: the workspace and the home folder. */
  readonly foreignRoots?: () => { readonly workspace: string | undefined; readonly home: string };
  /** Prompt folders of enabled plugin bundles, read after the folders above. */
  readonly bundleDirs?: () => readonly string[];
  /** A prompt file that could not be read; called again on each reload that finds it. */
  readonly unreadable?: (path: string, reason: string) => void;
  /** Runs after each reload with the fresh list. */
  readonly changed: (list: readonly PromptTemplate[]) => void;
  /** Whether a change under a folder reloads the list by itself (`reload.auto`); read on each reload. */
  readonly auto: () => boolean;
}) {
  const state: Store<LibraryState> = createStore(CLOSED);
  const patch = (next: Partial<LibraryState>): void => state.set({ ...state.get(), ...next });
  const watchers = new Map<string, FSWatcher>();
  let running: Promise<void> | undefined;
  let dirty = false;
  let disposed = false;

  const dirs = (): readonly { path: string; source: Source; foreign?: string }[] => {
    const project = deps.projectDir();
    const { directory, extraDirectories } = deps.config();
    return [
      { path: directory, source: "global" },
      ...extraDirectories.map((path) => ({ path, source: "global" as const })),
      ...(deps.bundleDirs?.() ?? []).map((path) => ({ path, source: "global" as const })),
      ...(project === undefined ? [] : [{ path: project, source: "project" as const }]),
    ];
  };
  /** Where prompts are read from: the folders above, then the switched-on folders of other setups. */
  const readDirs = (): readonly { path: string; source: Source; foreign?: string }[] => {
    const roots = deps.foreignRoots?.();
    if (roots === undefined) return dirs();
    return [
      ...dirs(),
      ...deps.config().foreignDirs.flatMap((folder) => [
        ...(roots.workspace === undefined
          ? []
          : [
              {
                path: join(roots.workspace, folder),
                source: "project" as const,
                foreign: folder,
              },
            ]),
        { path: join(roots.home, folder), source: "global" as const, foreign: folder },
      ]),
    ];
  };
  const dirOf = (scope: Source): string | undefined => dirs().find((d) => d.source === scope)?.path;

  function watchFolders(): void {
    const wanted = new Set(deps.auto() ? readDirs().map((d) => d.path) : []);
    for (const [path, watcher] of watchers) {
      if (wanted.has(path)) continue;
      watcher.close();
      watchers.delete(path);
    }
    for (const path of wanted) {
      if (watchers.has(path)) continue;
      try {
        const watcher = watch(path, { persistent: false }, () => void reload());
        watcher.on("error", () => {
          watcher.close();
          watchers.delete(path);
        });
        watchers.set(path, watcher);
      } catch {
        // A folder that does not exist yet is watched after the first prompt is written into it.
      }
    }
  }

  /** Reads both folders; a call during a read folds into one more read and resolves after it. */
  function reload(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (running !== undefined) {
      dirty = true;
      return running;
    }
    running = (async () => {
      // Watch before reading, so a file written between the read and the watch is not missed.
      watchFolders();
      try {
        do {
          dirty = false;
          const list = await loadTemplates(readDirs(), deps.unreadable);
          if (disposed) return;
          const { at, query } = state.get();
          const shown = filterTemplates(list, query).length;
          patch({ list, at: Math.min(at, Math.max(0, shown - 1)) });
          deps.changed(list);
        } while (dirty);
      } finally {
        running = undefined;
      }
    })();
    return running;
  }

  const fail = (reason: string): false => {
    patch({ error: reason });
    return false;
  };
  const text = (): PromptsConfig => deps.config();

  const newName = (list: readonly PromptTemplate[], base: string, scope: Source): string => {
    let name = `${base}${text().copySuffix}`;
    for (let n = 2; own(list, name, scope); n += 1) {
      name = `${base}${text().copySuffix}${n}`;
    }
    return name;
  };

  async function write(scope: Source, name: string, content: string, exclusive: boolean) {
    const dir = dirOf(scope);
    if (dir === undefined) return undefined;
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${name}.md`);
    await writeFile(path, content, exclusive ? { flag: "wx" } : {});
    return path;
  }

  return {
    state,
    reload,
    dispose(): void {
      disposed = true;
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    },
    open(): void {
      patch({ ...CLOSED, open: true, list: state.get().list });
      void reload();
    },
    close: (): void =>
      patch({ open: false, edit: undefined, confirming: undefined, error: undefined }),
    setQuery: (query: string): void => patch({ query, at: 0 }),
    move(step: number): void {
      const shown = filterTemplates(state.get().list, state.get().query).length;
      patch({ at: Math.max(0, Math.min(state.get().at + step, shown - 1)), confirming: undefined });
    },
    select: (at: number): void => patch({ at, confirming: undefined }),
    hasProject: (): boolean => deps.projectDir() !== undefined,
    startNew(name = ""): void {
      patch({
        edit: {
          original: undefined,
          scope: "global",
          name,
          description: "",
          hint: "",
          model: "",
          effort: "",
          body: text().starter,
        },
        confirming: undefined,
        error: undefined,
      });
    },
    /** A foreign prompt is edited as a new prompt of the user's own: saving never touches its file. */
    startEdit(template: PromptTemplate): void {
      const copy = template.foreign !== undefined;
      patch({
        edit: {
          original: copy ? undefined : template,
          scope: copy ? "global" : template.source,
          name: template.name,
          description:
            template.description === template.body.trim().split("\n")[0]
              ? ""
              : template.description,
          hint: template.arguments,
          model: template.model,
          effort: template.effort,
          body: template.body,
        },
        confirming: undefined,
        error: undefined,
      });
    },
    change(next: Partial<Edit>): void {
      const edit = state.get().edit;
      if (edit !== undefined) patch({ edit: { ...edit, ...next }, error: undefined });
    },
    cancelEdit: (): void => patch({ edit: undefined, error: undefined }),
    async save(): Promise<boolean> {
      const edit = state.get().edit;
      if (edit === undefined) return false;
      const name = edit.name.trim();
      if (!TEMPLATE_NAME.test(name)) return fail(text().invalidName);
      const { original } = edit;
      const same =
        original !== undefined && original.name === name && original.source === edit.scope;
      const taken = own(state.get().list, name, edit.scope);
      if (!same && taken) return fail(fill(text().exists, { name }));
      const content = serializeTemplate({
        description: edit.description,
        arguments: edit.hint,
        model: edit.model,
        effort: edit.effort,
        body: edit.body,
      });
      try {
        const path = await write(edit.scope, name, content, !same);
        if (path === undefined) return fail(fill(text().notFound, { name }));
        if (original !== undefined && !same) await unlink(original.path);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
      patch({ edit: undefined, error: undefined });
      await reload();
      const at = filterTemplates(state.get().list, state.get().query).findIndex(
        (t) => t.foreign === undefined && t.name === name && t.source === edit.scope,
      );
      if (at >= 0) patch({ at });
      return true;
    },
    async duplicate(template: PromptTemplate): Promise<boolean> {
      const scope = template.foreign === undefined ? template.source : "global";
      const name = newName(state.get().list, template.name, scope);
      try {
        if ((await write(scope, name, serializeTemplate(template), true)) === undefined) {
          return fail(fill(text().notFound, { name }));
        }
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
      patch({ query: "", error: undefined });
      await reload();
      patch({
        at: Math.max(
          0,
          state
            .get()
            .list.findIndex(
              (t) => t.foreign === undefined && t.name === name && t.source === scope,
            ),
        ),
      });
      return true;
    },
    confirmRemove(template: PromptTemplate): void {
      if (template.foreign === undefined) patch({ confirming: template.path });
      else patch({ error: fill(text().readOnly, { folder: template.foreign }) });
    },
    cancelRemove: (): void => patch({ confirming: undefined }),
    async remove(template: PromptTemplate): Promise<boolean> {
      if (template.foreign !== undefined) {
        patch({ confirming: undefined });
        return fail(fill(text().readOnly, { folder: template.foreign }));
      }
      try {
        await unlink(template.path);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
      patch({ confirming: undefined, error: undefined });
      await reload();
      return true;
    },
  };
}

export type Library = ReturnType<typeof createLibrary>;
