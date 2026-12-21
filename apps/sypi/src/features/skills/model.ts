import type { SkillsConfig } from "../../config/domains/skills.ts";
import type { SkillEntry, SkillsSource } from "../../runtime/skill-settings.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { tokensOfText } from "../context-viewer/model.ts";
import type { SkillUses } from "./uses.ts";

/** The estimated cost of the skill's entry in the skill list the model is shown. */
export const listingTokens = (skill: SkillEntry): number =>
  tokensOfText(`${skill.name}: ${skill.description}`);

export interface SkillsState {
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

export interface Skills {
  readonly state: Store<SkillsState>;
  readonly refresh: () => Promise<void>;
  readonly open: () => Promise<void>;
  readonly close: () => void;
  readonly setEnabled: (id: string, enabled: boolean) => Promise<void>;
  /** Show or hide the file of `id`. */
  readonly toggleFile: (id: string) => Promise<void>;
  /** Open the SKILL.md of `id` in the person's editor. */
  readonly edit: (id: string) => void;
  /** Ask before deleting the folder of `id`. */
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
  const refresh = async (): Promise<void> => {
    const mine = ++requests;
    patch({ status: "loading" });
    const listing = await source.list();
    // A slower, older answer must not replace the newest one.
    if (mine !== requests) return;
    const uses = host.uses?.counts(host.profile?.() ?? "Default") ?? {};
    if (listing.ok) patch({ status: "ready", skills: listing.skills, uses, error: undefined });
    else patch({ status: "failed", skills: [], error: listing.reason });
  };
  return {
    state,
    refresh,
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
