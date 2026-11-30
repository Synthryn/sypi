import type { SkillsConfig } from "../../config/domains/skills.ts";
import type { SkillEntry, SkillsSource } from "../../runtime/skill-settings.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export interface SkillsState {
  readonly open: boolean;
  readonly status: "idle" | "loading" | "ready" | "failed";
  readonly skills: readonly SkillEntry[];
  readonly error: string | undefined;
  /** The skill whose file is shown, with its text; `undefined` text means it could not be read. */
  readonly viewing: { readonly id: string; readonly text: string | undefined } | undefined;
}

const START: SkillsState = {
  open: false,
  status: "idle",
  skills: [],
  error: undefined,
  viewing: undefined,
};

export interface Skills {
  readonly state: Store<SkillsState>;
  readonly refresh: () => Promise<void>;
  readonly open: () => Promise<void>;
  readonly close: () => void;
  readonly setEnabled: (id: string, enabled: boolean) => Promise<void>;
  /** Show or hide the file of `id`. */
  readonly toggleFile: (id: string) => Promise<void>;
}

export function createSkills(source: SkillsSource, config: () => SkillsConfig): Skills {
  const state = createStore<SkillsState>(START);
  const patch = (next: Partial<SkillsState>): void => state.set((s) => ({ ...s, ...next }));
  let requests = 0;
  const refresh = async (): Promise<void> => {
    const mine = ++requests;
    patch({ status: "loading" });
    const listing = await source.list();
    // A slower, older answer must not replace the newest one.
    if (mine !== requests) return;
    if (listing.ok) patch({ status: "ready", skills: listing.skills, error: undefined });
    else patch({ status: "failed", skills: [], error: listing.reason });
  };
  return {
    state,
    refresh,
    async open() {
      patch({ open: true });
      await refresh();
    },
    close: () => patch({ open: false, viewing: undefined }),
    async setEnabled(id, enabled) {
      const result = await source.setEnabled(id, enabled, config().writeScope);
      if (!result.ok) return patch({ error: result.reason });
      patch({ error: undefined });
      await refresh();
    },
    async toggleFile(id) {
      if (state.get().viewing?.id === id) return patch({ viewing: undefined });
      const path = state.get().skills.find((skill) => skill.id === id)?.path;
      const text = path === undefined ? undefined : await source.read(path);
      patch({ viewing: { id, text } });
    },
  };
}
