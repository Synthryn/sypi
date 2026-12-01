import { META_KINDS, type MetaAddress } from "../../../protocol/src/meta-address.ts";
import type { SettingChange } from "../../../protocol/src/event-contract.ts";
import { protectedSettingReason } from "../../../protocol/src/setting-protection.ts";
import type { AddressKindSpec } from "./spec.ts";
import {
  AddressError,
  listing,
  type AddressEntry,
  type AddressRun,
  type SettingEntry,
} from "./types.ts";

const MAX_WRITE_BYTES = 1024;
/** The card shows both, and an activity text holds 1024 characters. */
const MAX_KEY = 128;
const MAX_VALUE = 512;

const settingRow = (setting: SettingEntry): AddressEntry => ({
  path: setting.key,
  detail: `${setting.value}  (${setting.source})`,
});

/** What the person decided about one proposed change. */
export type SettingChangeVerdict =
  | { readonly outcome: "session" | "saved" }
  | { readonly outcome: "declined"; readonly reason: string };

/** Puts one exact change to the person; applied only when they approve it. */
export interface SettingsChangePort {
  /** Throws an `AddressError` when nobody can be asked (no interactive client, the run stopped). */
  request(run: AddressRun, change: SettingChange): Promise<SettingChangeVerdict>;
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
      return exact === undefined
        ? listing("settings", found.map(settingRow))
        : `${exact.key} = ${exact.value}\nsource: ${exact.source}`;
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
              const key = address.path.join(".");
              if (key === "" || key.length > MAX_KEY)
                throw new AddressError("name the setting: @settings/<key>");
              const why = protectedSettingReason(key);
              if (why !== undefined)
                throw new AddressError(`${key} is ${why}; only the user can change it in Settings`);
              const value = content.trim();
              if (value === "" || value.length > MAX_VALUE || /[\r\n]/u.test(value))
                throw new AddressError(
                  `the new value is one non-empty line of at most ${MAX_VALUE} characters`,
                );
              if (run.attended !== true)
                throw new AddressError(
                  "no interactive client can approve this change; a setting changes only after the user approves that exact change",
                );
              const verdict = await port.request(run, { key, value });
              if (verdict.outcome === "declined")
                throw new AddressError(`the user declined the change: ${verdict.reason}`);
              return `${key} = ${value} (${verdict.outcome === "saved" ? "saved to the user's settings" : "until SyPi restarts"})`;
            },
          },
        }),
  };
}
