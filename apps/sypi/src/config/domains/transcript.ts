import { boolSetting, choiceSetting, intSetting, textSetting } from "../registry.ts";

const ui = (label: string) => ({ tab: "Chat", group: "Transcript", label });

export const transcriptStyle = choiceSetting({
  id: "transcript.style",
  default: "chat",
  options: ["chat", "flat", "compact"] as const,
  description:
    "How messages are drawn: chat bubbles, flat full-width blocks, or compact single-gap lines.",
  ui: ui("Message style"),
});

export const transcriptBubbleWidth = choiceSetting({
  id: "transcript.bubbleWidth",
  default: "auto",
  options: ["auto", "1/2", "2/3", "3/4", "4/5", "full"] as const,
  description:
    "Widest a chat bubble grows, as a share of the transcript width. auto: full width in Minimal, 4/5 in Full and Zen.",
  ui: ui("Bubble width"),
});

export const transcriptSpacing = intSetting({
  id: "transcript.spacing",
  default: 1,
  min: 0,
  max: 3,
  description: "Empty rows between messages.",
  ui: ui("Message spacing"),
});

export const transcriptBubblePaddingY = intSetting({
  id: "transcript.bubblePaddingY",
  default: 1,
  min: 0,
  max: 3,
  description: "Empty rows above and below the text inside a chat bubble.",
  ui: ui("Bubble padding (rows)"),
});

export const transcriptColumnWidth = textSetting({
  id: "transcript.columnWidth",
  default: "auto",
  pattern: /^(auto|(4\d|[5-9]\d|[1-3]\d\d|400))$/u,
  expect: "auto or a number from 40 to 400",
  description:
    "Widest the conversation grows, in columns; a wider window centres it, with equal margins at both sides. auto: Minimal fills the window, Full uses 100 and Zen 140; or type a number from 40 to 400 for all three.",
  ui: ui("Content width (columns)"),
});

export const transcriptGutter = textSetting({
  id: "transcript.gutter",
  default: "auto",
  pattern: /^(auto|[0-3])$/u,
  expect: "auto or a number from 0 to 3",
  description:
    "Empty columns at each side of the transcript, so no bubble touches the window edge. auto: 0 in Minimal, 2 in Full and Zen; or type a number from 0 to 3 for all three.",
  ui: ui("Side margin (columns)"),
});

export const transcriptRoleLabels = boolSetting({
  id: "transcript.roleLabels",
  default: true,
  description:
    "Show the role marker and name above each message of the flat and compact styles; a bubble is told apart by its side and the assistant's mark.",
  ui: ui("Role labels"),
});

export const transcriptGroupReplies = boolSetting({
  id: "transcript.groupReplies",
  default: true,
  description:
    "Draw an assistant turn's text, thinking and tool calls in one bubble under a single label; off gives each its own bubble.",
  ui: ui("Group a turn's messages"),
});

export const transcriptGroupChunk = intSetting({
  id: "transcript.groupChunk",
  default: 50,
  min: 2,
  max: 1000,
  description:
    "Most messages drawn in one piece of a long assistant turn; a longer turn continues in further pieces under the same label so only the visible ones are laid out.",
  ui: ui("Turn piece size (messages)"),
});

export const transcriptUserLabel = textSetting({
  id: "transcript.userLabel",
  default: "You",
  empty: true,
  description: "Name shown above your messages.",
  ui: ui("User label"),
});

export const transcriptAssistantLabel = textSetting({
  id: "transcript.assistantLabel",
  default: "SyPi",
  empty: true,
  description: "Name shown above the assistant's messages.",
  ui: ui("Assistant label"),
});

export const transcriptThinkingCollapsed = boolSetting({
  id: "transcript.thinkingCollapsed",
  default: true,
  description: "Thinking blocks start collapsed to one summary line.",
  ui: ui("Collapse thinking"),
});

export const transcriptThinkingHidden = boolSetting({
  id: "transcript.thinkingHidden",
  default: false,
  description:
    "Leave thinking blocks out of the transcript entirely; they are still kept in the session.",
  ui: ui("Hide thinking"),
});

export const transcriptThinkingLabel = textSetting({
  id: "transcript.thinkingLabel",
  default: "Thinking",
  empty: true,
  description: "Title of a thinking block.",
  ui: ui("Thinking label"),
});

export const transcriptThinkingOpenGlyph = textSetting({
  id: "transcript.thinkingOpenGlyph",
  default: "\u25be",
  empty: true,
  description: "Marker of an expanded thinking block.",
  ui: ui("Thinking open marker"),
});

export const transcriptThinkingClosedGlyph = textSetting({
  id: "transcript.thinkingClosedGlyph",
  default: "\u25b8",
  empty: true,
  description: "Marker of a collapsed thinking block.",
  ui: ui("Thinking closed marker"),
});

export const transcriptJumpLabel = textSetting({
  id: "transcript.jumpLabel",
  default: "Jump to live",
  description: "Text of the button that returns to the live end of the transcript.",
  ui: ui("Jump to live label"),
});

export const transcriptFoldCompacted = boolSetting({
  id: "transcript.foldCompacted",
  default: true,
  description:
    "After a compaction, fold the messages above its marker into one row you can open; the session keeps them and a reopened session shows them again.",
  ui: ui("Fold compacted history"),
});

export const transcriptFoldLabel = textSetting({
  id: "transcript.foldLabel",
  default: "{count} earlier messages are folded above the compaction. Show them",
  description: "Text of the button that opens the folded history; {count} is how many messages.",
  ui: ui("Folded history label"),
});

export const transcriptCodeLineNumbers = boolSetting({
  id: "transcript.codeLineNumbers",
  default: false,
  description: "Number the lines of fenced code in messages.",
  ui: ui("Code line numbers"),
});

export const transcriptCommitChips = boolSetting({
  id: "transcript.commitChips",
  default: true,
  description:
    "Show commit ids in replies (7 to 40 hex digits) as chips, like inline code, so they stand out and can be copied.",
  ui: ui("Commit id chips"),
});

export const transcriptPackageRequestLabel = textSetting({
  id: "transcript.packageRequestLabel",
  default: "Asked",
  empty: true,
  description:
    "Word before the package name on the quiet line that stands for a question an installed package asked the model on the user's behalf.",
  ui: ui("Package request label"),
});

export const transcriptPackageRequestCollapsed = boolSetting({
  id: "transcript.packageRequestCollapsed",
  default: true,
  description:
    "Package requests start folded to one line; unfold one to read the question the package sent.",
  ui: ui("Fold package requests"),
});

const failedText = (id: string, value: string, label: string, description: string) =>
  textSetting({ id: `transcript.${id}`, default: value, empty: true, description, ui: ui(label) });

export const transcriptFailedTitle = failedText(
  "failedTitle",
  "Request failed",
  "Failed turn title",
  "Title of the card that replaces the reply of a turn the provider failed.",
);
export const transcriptRetryLabel = failedText(
  "retryLabel",
  "Retry",
  "Retry button",
  "Button on a failed turn that sends the request again.",
);
export const transcriptCopyDetailsLabel = failedText(
  "copyDetailsLabel",
  "Copy details",
  "Copy details button",
  "Button on a failed turn that copies the provider's reason.",
);
export const transcriptBlockedTitle = failedText(
  "blockedTitle",
  "This session can't continue",
  "Blocked session title",
  "Title of the card shown when a session cannot rebuild its earlier messages into a request.",
);
export const transcriptRefusedTitle = failedText(
  "refusedTitle",
  "Request stopped",
  "Request stopped title",
  "Title of the card shown when a plugin refused to let a request go to the model; the next message can still be sent.",
);
export const transcriptNewSessionLabel = failedText(
  "newSessionLabel",
  "Start new session",
  "Start new session button",
  "Button on the blocked-session card that opens a fresh session.",
);
export const transcriptLimitTitle = failedText(
  "limitTitle",
  "Paused at the request limit",
  "Request limit title",
  "Title of the card shown when a turn used its whole model-request budget before finishing.",
);
export const transcriptContinueLabel = failedText(
  "continueLabel",
  "Continue",
  "Continue button",
  "Button on the request-limit card that sends the continue message to carry on.",
);
