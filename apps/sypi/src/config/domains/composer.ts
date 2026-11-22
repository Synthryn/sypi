import { choiceSetting, intSetting, textSetting } from "../registry.ts";

const ui = (group: string, label: string) => ({ tab: "Composer", group, label });

export const composerMinRows = intSetting({
  id: "composer.minRows",
  default: 3,
  min: 1,
  max: 20,
  description: "Height of the empty composer, in text rows.",
  ui: ui("Size", "Minimum rows"),
});

export const composerMaxRows = intSetting({
  id: "composer.maxRows",
  default: 8,
  min: 1,
  max: 40,
  description: "The composer grows with its text up to this many rows, then scrolls.",
  ui: ui("Size", "Maximum rows"),
});

export const composerNewlineKey = textSetting({
  id: "composer.newlineKey",
  default: "alt+enter",
  empty: true,
  pattern: /^((ctrl|alt|shift|super)\+)*[a-z0-9]+$/iu,
  expect: "a key chord such as alt+enter, or empty",
  description: "Extra chord that inserts a newline; Shift+Enter always does.",
  ui: ui("Keys", "Newline chord"),
});

export const composerPasteLines = intSetting({
  id: "composer.pasteLines",
  default: 10,
  min: 2,
  max: 10000,
  description: "A paste of at least this many lines collapses into a chip.",
  ui: ui("Paste", "Collapse from lines"),
});

export const composerPasteChars = intSetting({
  id: "composer.pasteChars",
  default: 2000,
  min: 2,
  max: 10000000,
  description: "A paste of at least this many characters collapses into a chip.",
  ui: ui("Paste", "Collapse from characters"),
});

export const composerPasteLabel = textSetting({
  id: "composer.pasteLabel",
  default: "[pasted {lines} lines]",
  description: "Text of a collapsed paste; {lines} and {chars} are replaced by its size.",
  ui: ui("Paste", "Chip label"),
});

export const composerHistorySize = intSetting({
  id: "composer.historySize",
  default: 100,
  min: 0,
  max: 10000,
  description: "Sent prompts remembered per session for Up/Down recall; 0 turns recall off.",
  ui: ui("History", "Prompts kept"),
});

export const composerCompletionRows = intSetting({
  id: "composer.completionRows",
  default: 6,
  min: 1,
  max: 20,
  description: "Most rows the slash-command popover shows at once.",
  ui: ui("Completion", "Popover rows"),
});

export const composerCompletionMatch = choiceSetting({
  id: "composer.completionMatch",
  default: "fuzzy",
  options: ["fuzzy", "prefix"] as const,
  description: "How typed text filters slash commands.",
  ui: ui("Completion", "Matching"),
});

export const composerSendLabel = textSetting({
  id: "composer.sendLabel",
  default: "Send",
  description: "Text of the send button.",
  ui: ui("Text", "Send label"),
});

export const composerStopLabel = textSetting({
  id: "composer.stopLabel",
  default: "Stop",
  description: "Text of the send button while a run is active.",
  ui: ui("Text", "Stop label"),
});
