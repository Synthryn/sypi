import { choiceSetting, sensitive, type SettingDefinition } from "../registry.ts";

const UI = { tab: "Agents", group: "Meta addresses" } as const;

/** What the model may do through `@kind/...` addresses: read only, or also write its own things. */
export const ADDRESS_WRITES = ["read-only", "allowed"] as const;

export const addressesModelWrites = sensitive(
  choiceSetting({
    id: "addresses.modelWrites",
    default: "read-only",
    options: ADDRESS_WRITES,
    description:
      "Whether the model may write through meta addresses. read-only: it only reads them. allowed: it may also message its own subagents (@agents/<id>), write its own artifacts (@out/<name>) and stop its own background jobs (@jobs/<id>). Settings, other sessions and packages' kinds are never writable. A run takes this when it starts.",
    ui: { ...UI, label: "Model writes" },
  }),
);

export const ADDRESSES_SETTINGS = [addressesModelWrites] as const;

export interface AddressesConfig {
  readonly modelWrites: (typeof ADDRESS_WRITES)[number];
}

export function addressesConfig(get: <T>(definition: SettingDefinition<T>) => T): AddressesConfig {
  return { modelWrites: get(addressesModelWrites) };
}
