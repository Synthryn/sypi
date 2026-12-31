import { boolSetting, choiceSetting, intSetting, textSetting } from "../registry.ts";

const ui = (group: string, label: string) => ({
  tab: "Composer",
  group,
  label,
});

export const composerBorder = choiceSetting({
  id: "composer.border",
  default: "none",
  options: ["none", "line", "accent"] as const,
  description: "Outline of the composer card: none, a thin line, or the accent colour.",
  ui: ui("Look", "Border"),
});

export const composerMarker = choiceSetting({
  id: "composer.marker",
  default: "chevron",
  options: ["chevron", "elbow", "none"] as const,
  description:
    "The mark in front of what you type: chevron (\u276f, or > in ASCII mode), elbow (\u2514, as Oh My Pi draws it) or none. Used in Minimal and Zen.",
  ui: ui("Look", "Prompt marker"),
});

export const composerAutoFocus = boolSetting({
  id: "composer.autoFocus",
  default: true,
  description:
    "Put the cursor in the composer when SyPi starts, so typing goes straight to the message.",
  ui: ui("Behaviour", "Focus on start"),
});

export const composerMinRows = intSetting({
  id: "composer.minRows",
  default: 1,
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

export const composerDoubleEscape = choiceSetting({
  id: "composer.doubleEscape",
  default: "none",
  options: ["none", "rewind", "tree"] as const,
  description:
    "What pressing Escape twice quickly does on an empty composer while nothing runs: nothing, open /rewind (needs the checkpoints package), or open the session tree.",
  ui: ui("Keys", "Double Escape"),
});

export const composerDoubleEscapeMs = intSetting({
  id: "composer.doubleEscapeMs",
  default: 500,
  min: 150,
  max: 2000,
  description:
    "Longest gap between two Escape presses that count as a double press, in milliseconds.",
  ui: ui("Keys", "Double Escape window (ms)"),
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

export const composerPasteMenuLines = intSetting({
  id: "composer.pasteMenuLines",
  default: 10,
  min: 0,
  max: 10000,
  description:
    "A paste of at least this many lines offers a menu: keep the chip, a code block, a tagged block or a file in the session's scratch folder. 0 turns the menu off.",
  ui: ui("Paste", "Menu from lines"),
});

export const composerPasteMenuWidth = intSetting({
  id: "composer.pasteMenuWidth",
  default: 48,
  min: 20,
  max: 120,
  description: "Columns wide the paste menu is, never wider than the window.",
  ui: ui("Paste", "Menu width"),
});

export const composerMaxMentions = intSetting({
  id: "composer.maxMentions",
  default: 16,
  min: 1,
  max: 200,
  description:
    "Most files one prompt attaches through mentions; further mentions stay as typed text only.",
  ui: ui("Files", "Most mentions per prompt"),
});

export const composerRawPasteKey = textSetting({
  id: "composer.rawPasteKey",
  default: "alt+u",
  empty: true,
  pattern: /^((ctrl|alt|shift|super)\+)*[a-z0-9]+$/iu,
  expect: "a key chord such as alt+u, or empty",
  description: "Press before pasting: the next paste is inserted as plain text, never collapsed.",
  ui: ui("Paste", "Raw paste chord"),
});

export const composerPasteLabel = textSetting({
  id: "composer.pasteLabel",
  default: "Pasted {lines} lines",
  description:
    "Words on the chip of a collapsed paste; {lines} and {chars} are replaced by its size.",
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

export const composerKeepClearedDraft = boolSetting({
  id: "composer.keepClearedDraft",
  default: true,
  description:
    "After one edit wipes a draft (select all, then delete or cut), Up in the empty composer brings the text back before it recalls sent prompts.",
  ui: ui("History", "Restore a cleared draft"),
});

export const composerCompletionRows = intSetting({
  id: "composer.completionRows",
  default: 6,
  min: 1,
  max: 20,
  description: "Most rows a completion popover shows at once.",
  ui: ui("Completion", "Popover rows"),
});

export const composerMinimalCompletionRows = intSetting({
  id: "composer.minimalCompletionRows",
  default: 9,
  min: 1,
  max: 20,
  description:
    "Most rows the Minimal slash menu shows at once; it scrolls around the chosen row and draws a scroll bar when there are more.",
  ui: ui("Completion", "Minimal popover rows"),
});

export const composerCompletionMatch = choiceSetting({
  id: "composer.completionMatch",
  default: "fuzzy",
  options: ["fuzzy", "prefix"] as const,
  description: "How typed text filters slash commands (/).",
  ui: ui("Completion", "Matching"),
});

export const composerSendLabel = textSetting({
  id: "composer.sendLabel",
  default: "Send",
  description: "Text of the send button.",
  ui: { tab: "Labels", group: "Composer", label: "Send label" },
});

export const composerStopLabel = textSetting({
  id: "composer.stopLabel",
  default: "Stop",
  description: "Text of the send button while a run is active and nothing is typed.",
  ui: { tab: "Labels", group: "Composer", label: "Stop label" },
});

export const composerNoFilesLabel = textSetting({
  id: "composer.noFilesLabel",
  default: "No matching files",
  description: "Row of the file popover when no file or folder matches what was typed.",
  ui: { tab: "Labels", group: "Composer", label: "No files label" },
});

export const composerQuitArmedLabel = textSetting({
  id: "composer.quitArmedLabel",
  default: "Turn stopped. Press {key} again to quit",
  description:
    "Toast shown when the interrupt key ({key}, Ctrl+C unless rebound) stopped a turn and a second press would quit.",
  ui: { tab: "Labels", group: "Composer", label: "Quit armed label" },
});

export const composerNoSkillsLabel = textSetting({
  id: "composer.noSkillsLabel",
  default: "No matching skills",
  description: "Row of the skill popover when no skill matches what was typed.",
  ui: { tab: "Labels", group: "Composer", label: "No skills label" },
});

export const composerCutFilesLabel = textSetting({
  id: "composer.cutFilesLabel",
  default: "File list cut: not every file is offered",
  description: "Row under the file popover when the folder holds more files than were listed.",
  ui: { tab: "Labels", group: "Composer", label: "Cut file list label" },
});

const prefixPattern = /^\S$/u;
const prefixExpect = "one visible character";

export const composerSlashPrefix = textSetting({
  id: "composer.slashPrefix",
  default: "/",
  pattern: prefixPattern,
  expect: prefixExpect,
  description: "Character that starts a command at the beginning of the prompt.",
  ui: ui("Completion", "Command prefix"),
});

export const composerSlashEnabled = boolSetting({
  id: "composer.slashEnabled",
  default: true,
  description: "Complete commands while typing the command prefix.",
  ui: ui("Completion", "Command completion"),
});

export const composerSlashMaxResults = intSetting({
  id: "composer.slashMaxResults",
  default: 50,
  min: 1,
  max: 500,
  description: "Most commands the popover collects; it shows Popover rows of them at once.",
  ui: ui("Completion", "Command results"),
});

export const composerFilePrefix = textSetting({
  id: "composer.filePrefix",
  default: "@",
  pattern: prefixPattern,
  expect: prefixExpect,
  description: "Character that starts a file or folder mention.",
  ui: ui("Files", "Mention prefix"),
});

export const composerFileEnabled = boolSetting({
  id: "composer.fileEnabled",
  default: true,
  description: "Complete file and folder mentions while typing the mention prefix.",
  ui: ui("Files", "File completion"),
});

export const composerFileMaxResults = intSetting({
  id: "composer.fileMaxResults",
  default: 50,
  min: 1,
  max: 500,
  description: "Most files and folders the mention popover collects.",
  ui: ui("Files", "File results"),
});

export const composerFileMatch = choiceSetting({
  id: "composer.fileMatch",
  default: "fuzzy",
  options: ["fuzzy", "prefix"] as const,
  description: "How typed text filters workspace paths.",
  ui: ui("Files", "File matching"),
});

export const composerSkillPrefix = textSetting({
  id: "composer.skillPrefix",
  default: "$",
  pattern: prefixPattern,
  expect: prefixExpect,
  description: "Character that starts a skill mention.",
  ui: ui("Skills", "Skill prefix"),
});

export const composerSkillEnabled = boolSetting({
  id: "composer.skillEnabled",
  default: true,
  description: "Complete skill names while typing the skill prefix.",
  ui: ui("Skills", "Skill completion"),
});

export const composerSkillMaxResults = intSetting({
  id: "composer.skillMaxResults",
  default: 50,
  min: 1,
  max: 500,
  description: "Most skills the popover collects.",
  ui: ui("Skills", "Skill results"),
});

export const composerSkillMatch = choiceSetting({
  id: "composer.skillMatch",
  default: "fuzzy",
  options: ["fuzzy", "prefix"] as const,
  description: "How typed text filters skill names.",
  ui: ui("Skills", "Skill matching"),
});

export const composerSkillRoots = textSetting({
  id: "composer.skillRoots",
  default: ".agents/skills",
  empty: true,
  description:
    "Comma-separated skill folders, each holding one folder per skill with a SKILL.md; relative paths start at the workspace.",
  ui: ui("Skills", "Skill folders"),
});

export const composerShellPrefix = textSetting({
  id: "composer.shellPrefix",
  default: "!",
  pattern: prefixPattern,
  expect: prefixExpect,
  description: "Character that makes the whole prompt a shell command run by you, not the model.",
  ui: ui("Shell", "Shell prefix"),
});

export const composerShellEnabled = boolSetting({
  id: "composer.shellEnabled",
  default: true,
  description: "Run a prompt that starts with the shell prefix as a shell command.",
  ui: ui("Shell", "Shell commands"),
});

export const composerShellAddToContext = boolSetting({
  id: "composer.shellAddToContext",
  default: true,
  description:
    "Share the output of a shell command with the model on the next prompt; a doubled shell prefix does the opposite for that one command.",
  ui: ui("Shell", "Share output with the model"),
});
