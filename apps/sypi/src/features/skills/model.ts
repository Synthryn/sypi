import { readdirSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import type { SkillsConfig } from "../../config/domains/skills.ts";
import type { SkillEntry, SkillsSource } from "../../runtime/skill-settings.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { tokensOfText } from "../context-viewer/model.ts";
import type { SkillUses } from "./uses.ts";

/** The estimated cost of the skill's entry in the skill list the model is shown. */
export const listingTokens = (skill: SkillEntry): number =>
  tokensOfText(`${skill.name}: ${skill.description}`);

interface SkillsState {
  readonly open: boolean;
  readonly status: "idle" | "loading" | "ready" | "failed";
  readonly skills: readonly SkillEntry[];
  readonly error: string | undefined;
  /** The skill whose file is shown, with its text; `undefined` text means it could not be read. */
  readonly viewing: { readonly id: string; readonly text: string | undefined } | undefined;
  /** The skill whose folder waits for a yes or no before it is deleted. */
  readonly confirming: string | undefined;
  /** How often each skill was invoked in the open profile, by skill id. */
  readonly uses: Readonly<Record<string, number>>;
}

const START: SkillsState = {
  open: false,
  status: "idle",
  skills: [],
  error: undefined,
  viewing: undefined,
  confirming: undefined,
  uses: {},
};

/** What keeps the list current while `reload.auto` is on. */
interface SkillsFollow {
  readonly auto: () => boolean;
  /** Absolute skill folders to watch; a missing one is picked up by the next read. */
  readonly roots: () => readonly string[];
}

/**
 * A skill root and the skill folders in it: `SKILL.md` sits one level down, so nothing deeper is
 * watched (a recursive watch costs one per folder a skill ships).
 */
function skillFolders(root: string): string[] {
  try {
    const entries = readdirSync(root, { withFileTypes: true });
    return [root, ...entries.filter((e) => e.isDirectory()).map((e) => join(root, e.name))];
  } catch {
    return [root];
  }
}

/** Writes of one edit (several files, a rename) arrive together; one read follows them. */
const SETTLE_MS = 150;

export interface Skills {
  readonly state: Store<SkillsState>;
  readonly refresh: () => Promise<void>;
  /** Starts or stops watching the skill folders after `reload.auto` or the folders changed. */
  readonly rewatch: () => void;
  readonly dispose: () => void;
  readonly open: () => Promise<void>;
  readonly close: () => void;
  readonly setEnabled: (id: string, enabled: boolean) => Promise<void>;
  readonly toggleFile: (id: string) => Promise<void>;
  /** Open the SKILL.md of `id` in the person's editor. */
  readonly edit: (id: string) => void;
  readonly requestDelete: (id: string) => void;
  readonly confirmDelete: () => Promise<void>;
  readonly cancelDelete: () => void;
}

/** What the page needs of the app around it. */
export interface SkillsHost {
  readonly uses?: SkillUses;
  readonly profile?: () => string;
  /** Opens `path` in the editor; the reason it could not, or `undefined` once it is open. */
  readonly edit?: (path: string) => string | undefined;
  readonly follow?: SkillsFollow;
}

export function createSkills(
  source: SkillsSource,
  config: () => SkillsConfig,
  host: SkillsHost = {},
): Skills {
  const state = createStore<SkillsState>(START);
  const patch = (next: Partial<SkillsState>): void => state.set((s) => ({ ...s, ...next }));
  const pathOf = (id: string): string | undefined =>
    state.get().skills.find((skill) => skill.id === id)?.path;
  let requests = 0;
  const watchers = new Map<string, FSWatcher>();
  let pending: ReturnType<typeof setTimeout> | undefined;
  const rereadSoon = (): void => {
    // A list nobody has read yet is read when first shown, not before.
    if (state.get().status === "idle") return;
    pending ??= setTimeout(() => {
      pending = undefined;
      void refresh(true);
    }, SETTLE_MS);
  };
  const rewatch = (): void => {
    const roots = host.follow?.auto() === true ? host.follow.roots() : [];
    const wanted = new Set(roots.flatMap(skillFolders));
    for (const [path, watcher] of watchers) {
      if (wanted.has(path)) continue;
      watcher.close();
      watchers.delete(path);
    }
    if (wanted.size === 0) {
      clearTimeout(pending);
      pending = undefined;
    }
    let added = false;
    for (const path of wanted) {
      if (watchers.has(path)) continue;
      try {
        const watcher = watch(path, { persistent: false }, (_, name) => {
          // A folder replaced under the same name needs a new watch.
          const child = name === null ? path : join(path, name);
          if (child !== path) {
            watchers.get(child)?.close();
            watchers.delete(child);
          }
          rereadSoon();
        });
        watcher.on("error", () => {
          watcher.close();
          watchers.delete(path);
        });
        watchers.set(path, watcher);
        added = true;
      } catch {
        // Not there yet: a later read watches it.
      }
    }
    // A new watcher hears nothing until the system has started it: read again once it has.
    if (added) rereadSoon();
  };
  /** `quiet` keeps the shown list while the new one is read. */
  const refresh = async (quiet = false): Promise<void> => {
    const mine = ++requests;
    rewatch();
    if (!quiet) patch({ status: "loading" });
    const listing = await source.list();
    // A slower, older answer must not replace the newest one.
    if (mine !== requests) return;
    const uses = host.uses?.counts(host.profile?.() ?? "Default") ?? {};
    if (listing.ok) patch({ status: "ready", skills: listing.skills, uses, error: undefined });
    else patch({ status: "failed", skills: [], error: listing.reason });
  };
  return {
    state,
    refresh: () => refresh(),
    rewatch,
    dispose() {
      requests++;
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
      clearTimeout(pending);
      pending = undefined;
    },
    async open() {
      patch({ open: true });
      await refresh();
    },
    close: () => patch({ open: false, viewing: undefined, confirming: undefined }),
    async setEnabled(id, enabled) {
      const result = await source.setEnabled(id, enabled, config().writeScope);
      if (!result.ok) return patch({ error: result.reason });
      patch({ error: undefined });
      await refresh();
    },
    async toggleFile(id) {
      if (state.get().viewing?.id === id) return patch({ viewing: undefined });
      const path = pathOf(id);
      const text = path === undefined ? undefined : await source.read(path);
      patch({ viewing: { id, text } });
    },
    edit(id) {
      const path = pathOf(id);
      if (path === undefined) return;
      patch({ error: host.edit?.(path) ?? undefined });
    },
    requestDelete: (id) => patch({ confirming: id }),
    cancelDelete: () => patch({ confirming: undefined }),
    async confirmDelete() {
      const id = state.get().confirming;
      const path = id === undefined ? undefined : pathOf(id);
      patch({ confirming: undefined });
      if (path === undefined) return;
      const result = await source.remove(path);
      if (!result.ok) return patch({ error: result.reason });
      patch({ error: undefined, viewing: undefined });
      await refresh();
    },
  };
}
