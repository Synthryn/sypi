import { META_KINDS, type MetaAddress } from "../../../protocol/src/meta-address.ts";
import type { SettingChange } from "../../../protocol/src/event-contract.ts";
import {
  protectedSettingReason,
  settingRefusal,
} from "../../../protocol/src/setting-protection.ts";
import { describeShape } from "./setting-catalog.ts";
import type { AddressKindSpec } from "./spec.ts";
import {
  AddressError,
  listing,
  type AddressEntry,
  type AddressRun,
  type SettingEntry,
} from "./types.ts";

/** The longest value the user may allow (4096 characters) at four bytes each. */
const MAX_WRITE_BYTES = 4 * 4096;
const MAX_KEY = 128;

const settingRow = (setting: SettingEntry): AddressEntry => ({
  path: setting.key,
  detail: `${setting.value}  (${setting.source})`,
});

/** One setting in full: value, source, and for a client setting its type, meaning and whether the agent may propose a change. */
function describe(setting: SettingEntry): string {
  const { catalog } = setting;
  if (catalog === undefined) return `${setting.key} = ${setting.value}\nsource: ${setting.source}`;
  const refusal = settingRefusal(catalog.id, catalog.sensitive);
  return [
    `${setting.key} = ${setting.value}`,
    `source: ${setting.source}`,
    `type: ${describeShape(catalog)}`,
    ...(catalog.default === undefined ? [] : [`default: ${catalog.default}`]),
    `about: ${catalog.description}`,
    refusal === undefined
      ? `change: write the new value to @settings/${setting.key} (until SyPi restarts) or @settings/${setting.key}/save (kept in the user's settings); the user approves it first${catalog.restart === true ? " and it applies after SyPi restarts" : ""}`
      : `change: not by you; ${refusal}`,
  ].join("\n");
}

/** What the person decided about one proposed change. */
export type SettingChangeVerdict =
  | { readonly outcome: "session" | "saved" }
  | { readonly outcome: "declined"; readonly reason: string }
  /** Nobody answered before the card timed out. */
  | { readonly outcome: "unanswered" };

/** The choices the card offers for one setting; a setting that waits for a restart is only worth saving. */
export interface SettingChangeOffer {
  readonly session: boolean;
  readonly save: boolean;
}

/** Puts one exact change to the person; applied only when they approve it. */
export interface SettingsChangePort {
  /** Longest proposed value in characters, as the user set it. */
  maxValueChars(): number;
  /** Throws an `AddressError` when nobody can be asked (no interactive client, the run stopped). */
  request(
    run: AddressRun,
    change: SettingChange,
    offer: SettingChangeOffer,
  ): Promise<SettingChangeVerdict>;
}

/**
 * Settings read as a listing. With a `port`, the model (writes enabled) may also propose one change
 * at a time to `@settings/<key>`: the person approves that exact key and value, or nothing happens.
 */
export function settingsKind(port?: SettingsChangePort): AddressKindSpec {
  return {
    kind: "settings",
    summary: META_KINDS.settings,
    backing: "generated",
    selector: "lines",
    async list(run) {
      return run.settings.map(settingRow);
    },
    async read(run, address) {
      const key = address.path.join(".");
      const found = run.settings.filter(
        (setting) => key === "" || setting.key === key || setting.key.startsWith(`${key}.`),
      );
      if (found.length === 0) throw new AddressError(`@settings/${key}: no such setting`);
      const exact = found.find((setting) => setting.key === key);
      return exact === undefined ? listing("settings", found.map(settingRow)) : describe(exact);
    },
    ...(port === undefined
      ? {}
      : {
          write: {
            performer: "handler" as const,
            scope: "settings" as const,
            tier: "write" as const,
            maxBytes: MAX_WRITE_BYTES,
            async handler(run: AddressRun, address: MetaAddress, content: string) {
              const named = address.path.join(".");
              // A setting itself called `<x>.save` keeps its own name; otherwise a trailing `save` asks to keep it.
              const save =
                named.endsWith(".save") && !run.settings.some((setting) => setting.key === named);
              const key = save ? named.slice(0, -".save".length) : named;
              if (key === "" || key.length > MAX_KEY)
                throw new AddressError("name the setting: @settings/<key> or @settings/<key>/save");
              const why = protectedSettingReason(key);
              if (why !== undefined)
                throw new AddressError(`${key} is ${why}; only the user can change it in Settings`);
              const known = run.settings.find((setting) => setting.key === key);
              if (known === undefined)
                throw new AddressError(
                  `@settings/${key}: no such setting; read @settings to list them`,
                );
              const { catalog } = known;
              const refusal =
                catalog === undefined
                  ? "a profile value"
                  : settingRefusal(catalog.id, catalog.sensitive);
              if (catalog === undefined || refusal !== undefined)
                throw new AddressError(
                  `${key} is ${refusal}; only the user can change it in Settings`,
                );
              const restart = catalog.restart === true;
              const canSession = catalog.live && !restart;
              if (!canSession && !catalog.global)
                throw new AddressError(
                  `${key} is set only by the user's project or profile files, not by a change you can propose`,
                );
              // A plain write never persists: the choice to keep a value is the `/save` address's, and the card offers exactly that.
              if (save && !catalog.global)
                throw new AddressError(`${key} cannot be kept in the user's settings by you`);
              // A project or profile file wins over the user's file, so saving there would change nothing.
              if (save && (catalog.source === "project" || catalog.source === "profile"))
                throw new AddressError(
                  `${key} is pinned by ${known.source}, which overrides the user's settings; saving would change nothing, and only the user can change it there`,
                );
              if (!save && !canSession)
                throw new AddressError(
                  `${key} cannot change for this session only${restart ? " (it applies after SyPi restarts)" : ""}; write to @settings/${key}/save to propose keeping it`,
                );
              const offer = { session: !save, save };
              const value = content.trim();
              const max = port.maxValueChars();
              if (value === "" || value.length > max || /[\r\n]/u.test(value))
                throw new AddressError(
                  `the new value is one non-empty line of at most ${max} characters`,
                );
              if (run.attended !== true)
                throw new AddressError(
                  "no interactive client can approve this change; a setting changes only after the user approves that exact change",
                );
              const verdict = await port.request(run, { key, value }, offer);
              if (verdict.outcome === "unanswered")
                throw new AddressError(
                  "the user did not answer in time and nothing changed; do not propose it again unless they ask",
                );
              if (verdict.outcome === "declined")
                throw new AddressError(`the user declined the change: ${verdict.reason}`);
              return verdict.outcome === "saved"
                ? `${key} = ${value} (saved to the user's settings${restart ? "; it applies after SyPi restarts" : ""})`
                : `${key} = ${value} (until SyPi restarts)`;
            },
          },
        }),
  };
}
