import type { SettingChange } from "../../../../../packages/protocol/src/event-contract.ts";
import { protectedSettingReason } from "../../../../../packages/protocol/src/setting-protection.ts";
import type { SettingDefinition, SettingsRegistry } from "../../config/registry.ts";
import type { Settings } from "../../config/settings.ts";

/** What the card shows of a proposed change, or why the client refuses it before the person is asked. */
export type SettingInspection =
  | { readonly ok: true; readonly from: string; readonly source: string }
  | { readonly ok: false; readonly reason: string };

export interface SettingChanges {
  inspect(change: SettingChange): SettingInspection;
  /** `session` sets the live layer; `saved` writes the user's global file. `undo` restores that layer's earlier value. */
  apply(
    change: SettingChange,
    scope: "session" | "saved",
  ):
    | { readonly ok: true; readonly undo: () => void }
    | { readonly ok: false; readonly reason: string };
}

const show = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

/** Text from the agent as the value the setting's own type takes; `undefined` when the type cannot be proposed as text. */
function coerce(definition: SettingDefinition, text: string): unknown {
  switch (definition.type) {
    case "boolean":
      return text === "true" ? true : text === "false" ? false : text;
    case "integer":
      return /^-?\d+$/u.test(text) ? Number(text) : text;
    case "string":
    case "enum":
      return text;
    case "object":
      return undefined;
  }
}

/**
 * The client's own check of an agent's proposal, against its real registry: the runtime refused the
 * obvious cases already, but only the client knows which settings are sensitive and what each takes.
 */
export function settingChanges(settings: Settings, registry: SettingsRegistry): SettingChanges {
  const resolve = (change: SettingChange) => {
    const definition = registry.get(change.key);
    if (definition === undefined) return { reason: `${change.key} is not a setting` } as const;
    const why =
      protectedSettingReason(change.key) ??
      (definition.sensitive
        ? "a sensitive setting (it runs a program, reaches a URL or weakens a protection)"
        : undefined);
    if (why !== undefined)
      return { reason: `${change.key} is ${why}; only you can change it in Settings` } as const;
    const proposed = coerce(definition, change.value);
    if (proposed === undefined)
      return { reason: `${change.key} is a structured setting; edit it in Settings` } as const;
    const checked = definition.parse(proposed);
    if ("error" in checked) return { reason: `${change.key} ${checked.error}` } as const;
    return { definition, value: checked.value } as const;
  };
  return {
    inspect(change) {
      const found = resolve(change);
      if ("reason" in found) return { ok: false, reason: found.reason };
      const now = settings.effective(found.definition);
      return {
        ok: true,
        from: show(now.value),
        source: now.source.layer,
      };
    },
    apply(change, scope) {
      const found = resolve(change);
      if ("reason" in found) return { ok: false, reason: found.reason };
      const layer = scope === "saved" ? "global" : "live";
      const earlier = settings.get(found.definition, layer);
      const wrote = settings.set(found.definition, found.value, layer);
      if (!wrote.ok) return { ok: false, reason: wrote.message };
      return {
        ok: true,
        undo: () => {
          // The person changed it since: their value stays.
          if (!Object.is(settings.get(found.definition, layer), found.value)) return;
          if (earlier === undefined) settings.reset(found.definition, layer);
          else settings.set(found.definition, earlier, layer);
        },
      };
    },
  };
}
