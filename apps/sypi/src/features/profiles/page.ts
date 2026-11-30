import type { ProfilesConfig } from "../../config/domains/profiles.ts";
import { profilesActive } from "../../config/definitions.ts";
import type { Settings } from "../../config/settings.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../session-commands/model.ts";
import type { Outcome, ProfileRow, ProfileStore } from "./store.ts";

export interface PageState {
  readonly open: boolean;
  /** The profile being looked at; `""` is no profile. */
  readonly selected: string;
  /** Which list the arrow keys move through. */
  readonly focus: "profiles" | "rows";
  readonly row: number;
  /** The name being typed for a new profile (inheriting from `selected`); `undefined` when not creating. */
  readonly creating: string | undefined;
  readonly notice: string | undefined;
  /** Bumped when anything the page draws changed. */
  readonly revision: number;
}

export interface ProfilesPage {
  readonly state: Store<PageState>;
  /** `""` (no profile) first, then every profile. */
  names(): string[];
  active(): string;
  rows(): ProfileRow[];
  open(): void;
  close(): void;
  move(delta: number): void;
  toggleFocus(): void;
  link(kind: "follow" | "freeze" | "detach"): void;
  startCreate(): void;
  setName(text: string): void;
  confirmCreate(): void;
  cancelCreate(): void;
  switchTo(name?: string): void;
}

/** What the Profiles page does; every change goes through the store, the page only draws it. */
export function createProfilesPage(deps: {
  readonly store: ProfileStore;
  readonly settings: Settings;
  readonly messages: () => ProfilesConfig;
}): ProfilesPage {
  const { store, settings } = deps;
  const state = createStore<PageState>({
    open: false,
    selected: "",
    focus: "profiles",
    row: 0,
    creating: undefined,
    notice: undefined,
    revision: 0,
  });
  const patch = (changes: Partial<PageState>): void =>
    state.set((s) => ({ ...s, ...changes, revision: s.revision + 1 }));
  settings.observe(() => patch({}));

  const names = (): string[] => ["", ...store.list()];
  const active = (): string => settings.profile ?? "";
  const rows = (): ProfileRow[] => {
    const { selected } = state.get();
    return selected === "" ? [] : store.rows(selected);
  };
  const report = (result: Outcome, success?: string): void =>
    patch({ notice: result.ok ? success : result.message });

  const switchTo = (name = state.get().selected): void => {
    if (name !== "" && !store.exists(name))
      return report({ ok: false, message: `profile ${name} not found` });
    const wrote = settings.set(profilesActive, name, "global");
    if (!wrote.ok) settings.set(profilesActive, name, "live");
    settings.useProfile(name === "" ? undefined : name);
    patch({
      notice: fill(deps.messages().switched, { name: name === "" ? deps.messages().none : name }),
    });
  };

  return {
    state,
    names,
    active,
    rows,
    open() {
      store.sync();
      patch({
        open: true,
        selected: active(),
        focus: "profiles",
        row: 0,
        creating: undefined,
        notice: undefined,
      });
    },
    close: () => patch({ open: false, creating: undefined }),
    move(delta) {
      const s = state.get();
      if (s.focus === "rows") {
        const count = rows().length;
        patch({ row: Math.max(0, Math.min(count - 1, s.row + delta)) });
        return;
      }
      const all = names();
      const at = Math.max(0, all.indexOf(s.selected));
      patch({ selected: all[Math.max(0, Math.min(all.length - 1, at + delta))] ?? "", row: 0 });
    },
    toggleFocus: () => patch({ focus: state.get().focus === "profiles" ? "rows" : "profiles" }),
    link(kind) {
      const { selected, row } = state.get();
      const target = rows()[row];
      if (selected === "" || target === undefined) return;
      report(store[kind](selected, target.id));
    },
    startCreate: () => patch({ creating: "", notice: undefined }),
    setName: (text) => patch({ creating: text }),
    confirmCreate() {
      const { creating, selected } = state.get();
      if (creating === undefined) return;
      const parent = selected === "" ? undefined : selected;
      const result = store.create(creating, parent);
      if (!result.ok) return report(result);
      patch({
        creating: undefined,
        selected: creating,
        row: 0,
        notice: fill(deps.messages().created, { name: creating }),
      });
    },
    cancelCreate: () => patch({ creating: undefined }),
    switchTo,
  };
}
