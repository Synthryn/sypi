import { boolSetting, choiceSetting, sensitive, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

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
const addressesComplete = boolSetting({
  id: "addresses.complete",
  default: true,
  description:
    "Complete meta address kinds and ids (@agents/, @session/, @out/ ...) in the message box after the file prefix.",
  ui: { ...UI, label: "Complete addresses" },
});

const ADDRESSES_TEXT = textTable("addresses", UI, {
  title: ["Open address", "Sheet title", "Heading of the sheet that shows what an address names."],
  placeholder: [
    "@agents/peers",
    "Address placeholder",
    "Hint in the address field of the Open address sheet.",
  ],
  open: ["Open", "Open button", "Button that reads the typed address."],
  close: ["Close", "Close button", "Button that closes the sheet."],
  loading: ["Reading\u2026", "Loading", "Shown while the runtime reads the address."],
  failed: [
    "Not read: {reason}",
    "Failure",
    "Shown when an address cannot be read; {reason} says why.",
  ],
  unavailable: [
    "No runtime is connected to read addresses.",
    "No runtime",
    "Shown when the Open address action runs without a runtime.",
  ],
});

export const ADDRESSES_SETTINGS = [
  addressesModelWrites,
  addressesComplete,
  ...Object.values(ADDRESSES_TEXT),
] as const;

export interface AddressesConfig extends TextValues<typeof ADDRESSES_TEXT> {
  readonly modelWrites: (typeof ADDRESS_WRITES)[number];
  readonly complete: boolean;
}

export function addressesConfig(get: <T>(definition: SettingDefinition<T>) => T): AddressesConfig {
  return {
    ...textValues(ADDRESSES_TEXT, get),
    modelWrites: get(addressesModelWrites),
    complete: get(addressesComplete),
  };
}
