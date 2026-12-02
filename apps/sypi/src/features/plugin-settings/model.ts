import {
  coercePluginSetting,
  type PluginSettingField,
} from "../../../../../packages/protocol/src/schemas/plugin-settings.ts";
import type { PluginSettingsConfig } from "../../config/domains/plugin-settings.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { ProfileDraft, ProfileEditorSource } from "../../runtime/profile-editor.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

type Saved = Readonly<Record<string, unknown>>;

/** One installed, enabled package that declares settings, with what its profile saves for it. */
export interface SettingsCard {
  readonly origin: string;
  readonly packageId: string;
  readonly name: string;
  readonly fields: readonly PluginSettingField[];
  readonly saved: Saved;
}

export interface SettingsState {
  readonly status: "idle" | "ready" | "failed";
  readonly profile: string | undefined;
  readonly cards: readonly SettingsCard[];
  /** What was typed or toggled and not yet saved, by `inputKey`. */
  readonly inputs: Readonly<Record<string, string | boolean>>;
  readonly notice: string | undefined;
  readonly error: string | undefined;
}

export interface PluginSettings {
  readonly state: Store<SettingsState>;
  /** The section is shown: read the profile and follow package changes until `hide`. */
  readonly refresh: () => Promise<void>;
  /** The section is gone: package changes no longer touch the profile. */
  readonly hide: () => void;
  readonly edit: (card: SettingsCard, field: PluginSettingField, value: string | boolean) => void;
  readonly save: (card: SettingsCard) => Promise<void>;
  /** Stop following the extension list. */
  readonly dispose: () => void;
}

export const cardKey = (card: Pick<SettingsCard, "origin" | "packageId">): string =>
  JSON.stringify([card.origin, card.packageId]);
export const inputKey = (card: SettingsCard, field: PluginSettingField): string =>
  `${cardKey(card)}${field.id}`;

/** What the profile saved for the package: its settings object (an empty one when it has none). */
export function savedOf(
  draft: Pick<ProfileDraft, "packages">,
  origin: string,
  packageId: string,
): Saved {
  const entry = draft.packages.find((p) => p.origin === origin && p.packageId === packageId);
  if (entry === undefined) return {};
  const parsed: unknown = JSON.parse(entry.value);
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Saved)
    : {};
}

/**
 * The settings packages declare in their manifest, saved into the active profile's package
 * settings. Only the declared keys are written; every other key the profile holds for the package
 * stays as it was. The runtime hands the package the new settings from its next admitted call.
 */
export function createPluginSettings(
  deps: { readonly extensions: ExtensionsSource; readonly editor: ProfileEditorSource },
  config: () => PluginSettingsConfig,
): PluginSettings {
  const state = createStore<SettingsState>({
    status: "idle",
    profile: undefined,
    cards: [],
    inputs: {},
    notice: undefined,
    error: undefined,
  });
  const patch = (next: Partial<SettingsState>): void => state.set((s) => ({ ...s, ...next }));
  const failed = (reason: string): void =>
    patch({ error: fill(config().failed, { reason }), notice: undefined });

  /** The profile as last read: a change in the installed packages redraws from it instead of reading the profile again. */
  let draft: ProfileDraft | undefined;

  // A change reads the profile only for a section on screen: an unseen read would supersede the
  // draft calls of a form saving package settings at the same moment (guided HTTP API setup).
  let shown = false;
  async function refresh(reread = true): Promise<void> {
    shown = true;
    const listing = await deps.extensions.list();
    if (!listing.ok) return patch({ status: "failed", cards: [], error: listing.reason });
    const eligible = listing.installed.filter(
      (item) => item.enabled && item.origin !== undefined && (item.settings?.length ?? 0) > 0,
    );
    if (eligible.length === 0) return patch({ status: "ready", cards: [], error: undefined });
    let profile = state.get().profile;
    if (reread || draft === undefined || profile === undefined) {
      const profiles = await deps.editor.list();
      if (!profiles.ok) return patch({ status: "failed", cards: [], error: profiles.reason });
      profile = profiles.active ?? profiles.profiles[0]?.id;
      if (profile === undefined)
        return patch({ status: "failed", cards: [], error: config().noProfile });
      const opened = await deps.editor.open(profile);
      if (!opened.ok) return patch({ status: "failed", cards: [], error: opened.reason });
      draft = opened.draft;
    }
    const read = draft;
    patch({
      status: "ready",
      profile,
      error: undefined,
      cards: eligible.map((item) => ({
        origin: item.origin as string,
        packageId: item.id,
        name: item.displayName ?? item.name,
        fields: item.settings ?? [],
        saved: savedOf(read, item.origin as string, item.id),
      })),
    });
  }

  async function save(card: SettingsCard): Promise<void> {
    const { profile, inputs } = state.get();
    if (profile === undefined) return;
    const next = new Map(Object.entries(card.saved));
    const sent: string[] = [];
    for (const field of card.fields) {
      const typed = inputs[inputKey(card, field)];
      if (typed === undefined) continue;
      const result = coercePluginSetting(field, typed);
      if (!result.ok)
        return patch({
          error: fill(config().invalid, { field: field.label, reason: result.reason }),
          notice: undefined,
        });
      if (result.value === undefined) next.delete(field.id);
      else next.set(field.id, result.value);
      sent.push(inputKey(card, field));
    }
    if (sent.length === 0) return;
    const set = await deps.editor.setPackage(
      profile,
      card.origin,
      card.packageId,
      JSON.stringify(Object.fromEntries(next)),
    );
    if (!set.ok) return failed(set.reason);
    const saved = await deps.editor.save(profile);
    if (!saved.ok) return failed(saved.reason);
    draft = saved.draft;
    const kept = Object.fromEntries(Object.entries(inputs).filter(([key]) => !sent.includes(key)));
    patch({
      inputs: kept,
      cards: state
        .get()
        .cards.map((c) =>
          cardKey(c) === cardKey(card)
            ? { ...c, saved: savedOf(saved.draft, card.origin, card.packageId) }
            : c,
        ),
      error: undefined,
      notice: config().saved,
    });
  }

  const stop = deps.extensions.onChanged?.(() => shown && void refresh(false));
  return {
    state,
    refresh: () => refresh(),
    hide: () => {
      shown = false;
    },
    edit: (card, field, value) =>
      patch({
        inputs: { ...state.get().inputs, [inputKey(card, field)]: value },
        notice: undefined,
      }),
    save,
    dispose: () => stop?.(),
  };
}
