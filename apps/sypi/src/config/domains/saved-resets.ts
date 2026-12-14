import { boolSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Saved resets" } as const;

/** Off until chosen: the provider endpoints behind saved resets are not official. */
export const savedResets = boolSetting({
  id: "usage.savedResets",
  default: false,
  description:
    "Show the saved rate-limit resets of each subscription account in /usage and offer /usage reset to spend one. Uses unofficial provider endpoints; a reset is only ever spent after you confirm.",
  ui: { ...UI, label: "Saved rate-limit resets" },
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
  windowName: [
    "the {window} limit",
    "Window name",
    "How a reset's window reads inside other lines.",
  ],
});

export const SAVED_RESETS_SETTINGS = [savedResets, ...Object.values(RESETS_TEXT)];

export type SavedResetsConfig = TextValues<typeof RESETS_TEXT> & { readonly enabled: boolean };

export function savedResetsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): SavedResetsConfig {
  return { ...textValues(RESETS_TEXT, get), enabled: get(savedResets) };
}
