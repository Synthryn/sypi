import {
  boolSetting,
  choiceSetting,
  intSetting,
  sensitive,
  type SettingDefinition,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Agents", group: "Meta addresses" } as const;

/** What the model may do through `@kind/...` addresses: read only, or also write its own things. */
export const ADDRESS_WRITES = ["read-only", "allowed"] as const;
/** Whether the model may propose settings changes (each one approved on a card), or only read settings. */
export const SETTINGS_WRITES = ["ask", "off"] as const;
/** How links in replies are drawn: the library's underline, the accent colour, or ink until hovered. */
export const LINK_STYLES = ["underline", "accent", "quiet"] as const;

export const addressesModelWrites = sensitive(
  choiceSetting({
    id: "addresses.modelWrites",
    default: "read-only",
    options: ADDRESS_WRITES,
    description:
      "Whether the model may write through meta addresses. read-only: it only reads them. allowed: it may also message its own agents and same-profile sessions (@agents/<id>, @agents/peers/<id>), stop its own subagents (@agents/<id>/stop), write its own scratch files (@out is a scratch folder for the run) and stop its own background jobs (@jobs/<id>). A package's kind is writable only when that package declares address-write and is enabled for the profile. Other profiles' sessions are never writable; settings changes have their own switch below. A run takes this when it starts.",
    ui: { ...UI, label: "Model writes" },
  }),
);
export const addressesSettingsWrites = sensitive(
  choiceSetting({
    id: "addresses.settingsWrites",
    default: "ask",
    options: SETTINGS_WRITES,
    description:
      "Whether the model may propose changes to your settings by writing @settings/<key>, even with model writes off. ask: every change waits for your approval card showing the exact setting and value (decline, until SyPi restarts, or save). off: it can read settings but not propose changes. It can never change credentials, approvals, permissions, redaction, programs or this setting. A run takes this when it starts.",
    ui: { ...UI, label: "Settings changes" },
  }),
);
const addressesSettingApprovalSeconds = sensitive(
  intSetting({
    id: "addresses.settingApprovalSeconds",
    default: 600,
    min: 30,
    max: 3600,
    description:
      "Seconds a settings-change card waits for you before it counts as a refusal and the agent is told nothing changed.",
    ui: { ...UI, label: "Settings card timeout (seconds)" },
  }),
);
const addressesSettingMaxValueChars = sensitive(
  intSetting({
    id: "addresses.settingMaxValueChars",
    default: 512,
    min: 64,
    max: 4096,
    description:
      "Longest new value, in characters, the agent may propose for a setting. A longer proposal is refused before you are asked; structured settings are one line of JSON.",
    ui: { ...UI, label: "Settings value length" },
  }),
);
const addressesSessionSearchSessions = intSetting({
  id: "addresses.sessionSearchSessions",
  default: 400,
  min: 1,
  max: 2000,
  description:
    "How many of the newest saved sessions an agent's @session search looks through. A search that hits this limit says so.",
  ui: { ...UI, label: "Session search: sessions scanned" },
});
const addressesSessionSearchRecords = intSetting({
  id: "addresses.sessionSearchRecords",
  default: 4000,
  min: 100,
  max: 20_000,
  description:
    "How many saved records of each session an agent's @session search reads. A longer session is searched only up to this point, and the search says so.",
  ui: { ...UI, label: "Session search: records per session" },
});
const addressesSessionSearchBudget = intSetting({
  id: "addresses.sessionSearchBudget",
  default: 16_384,
  min: 256,
  max: 65_536,
  description:
    "Bytes an @session search result may take unless the agent asks for another budget with ?budget=; anything longer is cut.",
  ui: { ...UI, label: "Session search: result size (bytes)" },
});
const addressesReplyPerMinute = intSetting({
  id: "addresses.replyPerMinute",
  default: 6,
  min: 0,
  max: 60,
  description:
    "How many mid-task replies (@reply) the agent may post to you a minute without ending its turn. 0 turns them off. A subagent or an unattended run can never post one.",
  ui: { ...UI, label: "Mid-task replies a minute" },
});
const addressesLinks = boolSetting({
  id: "addresses.links",
  default: true,
  description:
    "Draw the meta addresses (@session/<id>, @out/<name>, @docs/...) in the model's replies as links that open what they name, read-only. Off: they stay plain text.",
  ui: { ...UI, label: "Link addresses" },
});
const addressesLinkStyle = choiceSetting({
  id: "addresses.linkStyle",
  default: "underline",
  options: LINK_STYLES,
  description:
    "How links in replies look (addresses and web links). underline: the default. accent: accent colour. quiet: normal text colour until hovered.",
  ui: { ...UI, label: "Link style" },
});

const ADDRESSES_TEXT = textTable("addresses", UI, {
  title: ["Address", "Viewer title", "Heading of the sheet that shows what an address names."],
  close: ["Close", "Close button", "Button that closes the viewer."],
  loading: ["Reading\u2026", "Loading", "Shown while the runtime reads the address."],
  notFound: [
    "Can\u2019t show this: {reason}",
    "Unreadable",
    "Shown when an address cannot be read (missing, or not allowed); {reason} says why.",
  ],
  unavailable: [
    "No runtime is connected to read addresses.",
    "No runtime",
    "Shown when an address is followed without a runtime.",
  ],
  more: [
    "\u2026 {n} more lines; the agent can read the rest with a range.",
    "More lines",
    "Shown under a long address; {n} counts the lines not drawn.",
  ],
  open: ["Open {address}", "Link label", "Label of the link that opens an address in a tool card."],
  midReplyLabel: [
    "Update",
    "Mid-task reply label",
    "Label on a message the agent posted to you while it was still working.",
  ],
});

export const ADDRESSES_SETTINGS = [
  addressesModelWrites,
  addressesSettingsWrites,
  addressesSettingApprovalSeconds,
  addressesSettingMaxValueChars,
  addressesSessionSearchSessions,
  addressesSessionSearchRecords,
  addressesSessionSearchBudget,
  addressesReplyPerMinute,
  addressesLinks,
  addressesLinkStyle,
  ...Object.values(ADDRESSES_TEXT),
] as const;

export interface AddressesConfig extends TextValues<typeof ADDRESSES_TEXT> {
  readonly modelWrites: (typeof ADDRESS_WRITES)[number];
  readonly settingsWrites: (typeof SETTINGS_WRITES)[number];
  readonly settingApprovalSeconds: number;
  readonly settingMaxValueChars: number;
  readonly sessionSearchSessions: number;
  readonly sessionSearchRecords: number;
  readonly sessionSearchBudget: number;
  readonly replyPerMinute: number;
  readonly links: boolean;
  readonly linkStyle: (typeof LINK_STYLES)[number];
}

export function addressesConfig(get: <T>(definition: SettingDefinition<T>) => T): AddressesConfig {
  return {
    ...textValues(ADDRESSES_TEXT, get),
    modelWrites: get(addressesModelWrites),
    settingsWrites: get(addressesSettingsWrites),
    settingApprovalSeconds: get(addressesSettingApprovalSeconds),
    settingMaxValueChars: get(addressesSettingMaxValueChars),
    sessionSearchSessions: get(addressesSessionSearchSessions),
    sessionSearchRecords: get(addressesSessionSearchRecords),
    sessionSearchBudget: get(addressesSessionSearchBudget),
    replyPerMinute: get(addressesReplyPerMinute),
    links: get(addressesLinks),
    linkStyle: get(addressesLinkStyle),
  };
}
