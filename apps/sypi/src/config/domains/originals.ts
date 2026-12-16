import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Original outputs" } as const;

const ORIGINALS_TEXT = textTable("originals", UI, {
  title: ["Original outputs", "Title", "Heading of the stored original view."],
  scope: [
    "Only original bytes expire. History and receipts are kept. Active work and pinned originals are protected.",
    "Scope note",
    "Line that says what expires and what does not.",
  ],
  cardButton: [
    "Show original",
    "Card button",
    "Button on a tool card that opens the stored original of its output; empty hides it.",
  ],
  reading: ["Reading the stored original", "Reading", "Shown while the runtime is asked."],
  stored: ["Stored original.", "Complete", "Shown when the whole original is displayed."],
  storedPartial: [
    "Stored original preview (partial).",
    "Preview",
    "Shown when only a preview of the original is displayed.",
  ],
  window: [
    "Bytes {start}–{end} of {total} · one stored JSON window · producer not rerun",
    "Byte window",
    "Which bytes of a long original are shown; {start}, {end} and {total}.",
  ],
  splitNote: [
    "Window splits a UTF-8 character · showing base64 of stored bytes",
    "Split character",
    "Shown when a byte window ends inside a multi-byte character.",
  ],
  expired: [
    "Original expired. Stored bytes were removed; history and receipts remain. The producer was not rerun.",
    "Expired",
    "Shown when the original's bytes were removed.",
  ],
  unavailable: ["Original unavailable.", "Unavailable", "Shown when no original is stored."],
  failed: [
    "Original output action failed. Refresh before retrying.",
    "Failed",
    "Shown when the runtime could not answer.",
  ],
  unsupported: [
    "This runtime keeps no stored originals",
    "Unsupported",
    "Shown when the runtime offers no originals.",
  ],
  pinned: ["Original pinned; it will not expire.", "Pinned", "Shown after pinning an original."],
  unpinned: [
    "Original unpinned; normal retention applies.",
    "Unpinned",
    "Shown after unpinning an original.",
  ],
  pinExpired: [
    "Original expired; pinning cannot restore bytes.",
    "Pin too late",
    "Shown when an original expired before it was pinned.",
  ],
  pinLabel: ["Pin original", "Pin button", "Button that pins the displayed original."],
  unpinLabel: ["Unpin original", "Unpin button", "Button that unpins the displayed original."],
  captureLimit: [
    "Capture interrupted or limited; storage limit {limit} bytes per stream.",
    "Capture limit",
    "Shown when the original was not captured in full; {limit}.",
  ],
  captureInterrupted: [
    "Capture interrupted or limited.",
    "Capture interrupted",
    "Shown when the original was not captured in full and no limit is known.",
  ],
  retention: ["Retention: {days} days", "Retention line", "How long originals are kept; {days}."],
  retentionPrompt: [
    "Retention days",
    "Retention prompt",
    "Shown before the field while the retention is edited.",
  ],
  retentionSaved: [
    "Retention saved. Applies at the next maintenance boundary; expired bytes cannot be restored.",
    "Retention saved",
    "Shown after the retention was saved.",
  ],
  retentionConflict: [
    "Retention changed elsewhere; current value reloaded.",
    "Retention conflict",
    "Shown when the retention was changed by someone else.",
  ],
  retentionInvalid: [
    "Enter a whole number of days.",
    "Retention invalid",
    "Shown when the typed retention is not a number of days.",
  ],
  previous: [
    "Previous byte window",
    "Previous button",
    "Button for the byte window before this one.",
  ],
  next: ["Next byte window", "Next button", "Button for the byte window after this one."],
  close: ["Close originals", "Close button", "Button that closes the view."],
  rawLabel: ["Raw", "Raw button", "Button that shows the stored JSON as it is."],
  formattedLabel: [
    "Formatted",
    "Formatted button",
    "Button that shows the stored output as cards.",
  ],
  detailsLabel: [
    "Show details",
    "Show details button",
    "Button that shows the runtime's ids and permissions.",
  ],
  hideDetailsLabel: ["Hide details", "Hide details button", "Button that hides them again."],
  operationLabel: ["Request", "Request heading", "Heading of what the call asked for."],
  resultLabel: ["Result", "Result heading", "Heading of what the call returned."],
  partialChip: [
    "Partial capture",
    "Partial chip",
    "Chip shown when the output was not captured in full.",
  ],
  pinnedChip: ["Pinned", "Pinned chip", "Chip shown while the original is pinned."],
  keyRaw: ["r", "Raw key", "Switches between the cards and the raw stored JSON."],
  keyDetails: ["i", "Details key", "Shows or hides the runtime's ids and permissions."],
  hints: [
    "Left/Right byte window  Up/Down scroll  p pin  d retention  r raw  i details  Esc close",
    "Hints",
    "Key hints at the bottom of the view.",
  ],
  hintsRetention: [
    "Enter save  Esc cancel",
    "Retention hints",
    "Key hints while the retention days are edited.",
  ],
  keyPrevious: ["arrowleft", "Previous key", "Shows the byte window before this one."],
  keyNext: ["arrowright", "Next key", "Shows the byte window after this one."],
  keyPin: ["p", "Pin key", "Pins or unpins the displayed original."],
  keyRetention: ["d", "Retention key", "Starts editing the retention days."],
});

const windowBytes = intSetting({
  id: "originals.windowBytes",
  default: 8192,
  min: 256,
  max: 8192,
  description: "Bytes of a long original shown at a time; the runtime serves at most 8192.",
  ui: { ...UI, label: "Window bytes" },
});
const showOnCards = boolSetting({
  id: "originals.showOnCards",
  default: false,
  description:
    "Offer a button in the header of a tool card whose output has a stored original. Off by default: the card's context menu opens the original either way.",
  ui: { ...UI, label: "Button on cards" },
});

const valueChars = intSetting({
  id: "originals.valueChars",
  default: 160,
  min: 20,
  max: 2000,
  description: "Characters of one request value shown before it is cut; Raw shows it whole.",
  ui: { ...UI, label: "Value characters" },
});

export const ORIGINALS_SETTINGS = [
  ...Object.values(ORIGINALS_TEXT),
  windowBytes,
  showOnCards,
  valueChars,
];

export type OriginalsConfig = TextValues<typeof ORIGINALS_TEXT> & {
  readonly windowBytes: number;
  readonly showOnCards: boolean;
  readonly valueChars: number;
};

export function originalsConfig(get: <T>(definition: SettingDefinition<T>) => T): OriginalsConfig {
  return {
    ...textValues(ORIGINALS_TEXT, get),
    windowBytes: get(windowBytes),
    showOnCards: get(showOnCards),
    valueChars: get(valueChars),
  };
}
