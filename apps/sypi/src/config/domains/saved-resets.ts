import { boolSetting, intSetting, sensitive, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Saved resets" } as const;

/** Off until chosen: the provider endpoints behind saved resets are not official. A project file cannot choose it or a spend. */
export const savedResets = sensitive(
  boolSetting({
    id: "usage.savedResets",
    default: false,
    description:
      "Show the saved rate-limit resets of each subscription account in /usage and offer /usage reset to spend one. Uses unofficial provider endpoints; a reset is only ever spent after you confirm.",
    ui: { ...UI, label: "Saved rate-limit resets" },
  }),
);

const AUTO = { ...UI, group: "Saved resets (automatic)" } as const;

/** Spending on your behalf is the risky part, so every automatic spend setting starts off. */
export const autoSpendAfterMinutes = sensitive(
  intSetting({
    id: "savedResets.autoSpendAfterMinutes",
    default: 0,
    min: 0,
    max: 1440,
    description:
      "Spend one saved reset of a subscription account that has been blocked by a usage limit for this many minutes (any vendor with saved resets). 0 never spends automatically. Needs usage.savedResets.",
    ui: { ...AUTO, label: "Auto-spend after blocked minutes" },
  }),
);

export const keepInReserve = sensitive(
  intSetting({
    id: "savedResets.keepInReserve",
    default: 0,
    min: 0,
    max: 20,
    description:
      "How many saved resets per account an automatic spend after a block leaves unspent. Expiry salvage may still spend a reset that is about to be lost.",
    ui: { ...AUTO, label: "Keep in reserve" },
  }),
);

export const salvageExpiring = sensitive(
  boolSetting({
    id: "savedResets.salvageExpiring",
    default: false,
    description:
      "Spend a saved reset that would otherwise expire within savedResets.spendBeforeExpiryHours, ignoring the reserve. Needs usage.savedResets.",
    ui: { ...AUTO, label: "Salvage expiring resets" },
  }),
);

export const spendBeforeExpiryHours = sensitive(
  intSetting({
    id: "savedResets.spendBeforeExpiryHours",
    default: 6,
    min: 1,
    max: 720,
    description: "How close to its expiry, in hours, a saved reset is spent by expiry salvage.",
    ui: { ...AUTO, label: "Spend before expiry (hours)" },
  }),
);

export const notifyBeforeExpiry = boolSetting({
  id: "savedResets.notifyBeforeExpiry",
  default: true,
  description:
    "Post a notice, once per reset, when a saved reset is about to expire. Needs usage.savedResets.",
  ui: { ...AUTO, label: "Notify before a reset expires" },
});

export const expiryNoticeHours = intSetting({
  id: "savedResets.expiryNoticeHours",
  default: 24,
  min: 1,
  max: 720,
  description: "How many hours before its expiry a saved reset is announced.",
  ui: { ...AUTO, label: "Expiry notice lead (hours)" },
});

const RESETS_TEXT = textTable("savedResets", UI, {
  heading: ["Saved resets", "Heading", "Heading over the accounts' saved resets in /usage."],
  available: ["{account}: {count} available", "Available line", "One account's saved resets."],
  credit: ["{title} · {window} · expires {expires}", "Credit line", "One saved reset."],
  anyWindow: ["a limit", "Unnamed window", "Window of a saved reset that names none."],
  never: ["never", "No expiry", "Expiry of a saved reset that has none."],
  anyAccount: ["any account", "Any account", "Stands in for the account when none is named."],
  error: ["saved resets for {account}: {error}", "Error line", "A failed read of saved resets."],
  disabled: [
    "Saved resets are off. Turn on usage.savedResets to read and spend them.",
    "Off notice",
    "Shown by /usage reset while off.",
  ],
  pickLine: ["{account} · {title} · clears {window}", "Picker line", "One choice."],
  confirm: [
    "Spend a saved reset on {account}? It clears {window} and spends 1 of {count} saved resets. This cannot be undone.",
    "Confirm question",
    "The question before a reset is spent.",
  ],
  pickHints: [
    "Up/Down choose  Enter continue  Esc close",
    "Picker hints",
    "Key hints while choosing a saved reset.",
  ],
  confirmHints: [
    "Enter spend 1 saved reset  Esc cancel",
    "Confirm hints",
    "Key hints under the confirmation.",
  ],
  reset: [
    "Saved reset spent on {account}: {window} cleared",
    "Reset outcome",
    "After a reset was spent.",
  ],
  resetAny: [
    "Saved reset spent on {account}: its limit was cleared",
    "Reset outcome, no window",
    "A spent reset whose provider named no window.",
  ],
  alreadyRedeemed: [
    "This saved reset on {account} was already spent; nothing more was spent",
    "Already spent outcome",
    "Credit already redeemed.",
  ],
  noCredit: [
    "{account} has no saved reset left",
    "No credit outcome",
    "The account has no credit.",
  ],
  nothingToReset: [
    "{account} has nothing to reset: no limit is in force, and no saved reset was spent",
    "Nothing to reset outcome",
    "No window needs clearing.",
  ],
  spendFailed: [
    "spending a saved reset on {account} failed: {error}",
    "Spend error",
    "A failed spend.",
  ],
  wall: [
    "{count} saved resets on {account} — /usage reset to spend",
    "Wall notice",
    "Shown at a limit wall; spends nothing.",
  ],
  expiring: [
    "A saved reset on {account} ({window}) expires in {hours} h; /usage reset spends it",
    "Expiry notice",
    "A saved reset is about to expire.",
  ],
  reserve: [
    "{account} is blocked, but its {count} saved reset(s) are kept in reserve; nothing was spent",
    "Reserve notice",
    "Automatic spend skipped because of the reserve.",
  ],
  autoSpent: [
    "Automatic: {outcome}",
    "Automatic spend line",
    "Prefixes the outcome of a reset spent by the automatic settings.",
  ],
  windowName: [
    "the {window} limit",
    "Window name",
    "How a reset's window reads inside other lines.",
  ],
});

export const SAVED_RESETS_SETTINGS = [
  savedResets,
  autoSpendAfterMinutes,
  keepInReserve,
  salvageExpiring,
  spendBeforeExpiryHours,
  notifyBeforeExpiry,
  expiryNoticeHours,
  ...Object.values(RESETS_TEXT),
];

export type SavedResetsConfig = TextValues<typeof RESETS_TEXT> & {
  readonly enabled: boolean;
  readonly autoSpendAfterMinutes: number;
  readonly keepInReserve: number;
  readonly salvageExpiring: boolean;
  readonly spendBeforeExpiryHours: number;
  readonly notifyBeforeExpiry: boolean;
  readonly expiryNoticeHours: number;
};

export function savedResetsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): SavedResetsConfig {
  return {
    ...textValues(RESETS_TEXT, get),
    enabled: get(savedResets),
    autoSpendAfterMinutes: get(autoSpendAfterMinutes),
    keepInReserve: get(keepInReserve),
    salvageExpiring: get(salvageExpiring),
    spendBeforeExpiryHours: get(spendBeforeExpiryHours),
    notifyBeforeExpiry: get(notifyBeforeExpiry),
    expiryNoticeHours: get(expiryNoticeHours),
  };
}
