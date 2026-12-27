import {
  boolSetting,
  choiceSetting,
  type SettingDefinition,
  type ReadSetting,
} from "../registry.ts";

const ui = (group: string, label: string) => ({ tab: "Chat", group, label });

const userAlign = choiceSetting({
  id: "chat.userAlign",
  default: "auto",
  options: ["auto", "right", "left"] as const,
  description:
    "Which side your own messages sit on in the bubble style. auto: left in Minimal, right in Full and Zen.",
  ui: ui("Messages", "Your messages"),
});
const avatar = choiceSetting({
  id: "chat.avatar",
  default: "gem",
  options: ["gem", "initial", "none"] as const,
  description:
    "The small mark beside each author: the theme's mark, the first letter of the author's name, or nothing.",
  ui: ui("Messages", "Author mark"),
});
const timestampWhen = choiceSetting({
  id: "chat.timestampWhen",
  default: "always",
  options: ["always", "hover"] as const,
  description:
    "Show a message's time all the time, or only while the pointer is over it (a tap on a touch screen). Turn times off under Timestamps.",
  ui: ui("Timestamps", "Show time"),
});
const timestampFormat = choiceSetting({
  id: "chat.timestampFormat",
  default: "time",
  options: ["time", "date-time"] as const,
  description: "Clock time alone, or the date before it (clock times only, not 'how long ago').",
  ui: ui("Timestamps", "Time format"),
});
const markdownSpacing = choiceSetting({
  id: "chat.markdownSpacing",
  default: "normal",
  options: ["tight", "normal", "loose"] as const,
  description: "Empty rows between the paragraphs, lists and code blocks of a reply.",
  ui: ui("Markdown", "Spacing"),
});
const headingStyle = choiceSetting({
  id: "chat.headingStyle",
  default: "sized",
  options: ["sized", "bold", "accent"] as const,
  description:
    "Headings in a reply: graded sizes where the terminal can draw them, bold text at the body size, or bold in the accent colour.",
  ui: ui("Markdown", "Headings"),
});
const codeBorder = choiceSetting({
  id: "chat.codeBorder",
  default: "none",
  options: ["none", "line"] as const,
  description: "A thin outline around fenced code.",
  ui: ui("Code blocks", "Border"),
});
const codeBackground = choiceSetting({
  id: "chat.codeBackground",
  default: "sunk",
  options: ["card", "sunk", "none"] as const,
  description:
    "Fill behind fenced code: the card colour, the darker page colour, or none (code sits on the bubble).",
  ui: ui("Code blocks", "Background"),
});
const codeWrap = boolSetting({
  id: "chat.codeWrap",
  default: true,
  description: "Fold long code lines onto further rows instead of clipping them at the edge.",
  ui: ui("Code blocks", "Wrap long lines"),
});
const toolDensity = choiceSetting({
  id: "chat.toolDensity",
  default: "auto",
  options: ["auto", "compact", "normal"] as const,
  description:
    "Padding of tool cards: compact keeps the header to one row; normal pads it. Auto follows the layout density (normal when comfortable, else compact).",
  ui: ui("Tool cards", "Density"),
});
export const toolActivity = choiceSetting({
  id: "chat.toolActivity",
  default: "detailed",
  options: ["detailed", "concise", "hidden"] as const,
  description:
    "Tool calls in the transcript: detailed cards that open to their output, concise header rows that stay folded, or hidden. A failed call always shows, and approvals still appear in the approval panel.",
  ui: ui("Tool cards", "Activity"),
});
const markdownColors = boolSetting({
  id: "chat.markdownColors",
  default: true,
  description:
    "Colour links and inline code in replies; off draws them in the body colour (links stay underlined, code stays monospaced) and ignores the accent heading style.",
  ui: ui("Markdown", "Colours"),
});
const showLinkUrl = choiceSetting({
  id: "chat.showLinkUrl",
  default: "auto",
  options: ["auto", "always", "never"] as const,
  description:
    "Write the address in parentheses after a named web link in a reply. auto does it only when terminal hyperlinks are off, since then the link cannot be clicked.",
  ui: ui("Markdown", "Show link address"),
});
const toolsOpen = choiceSetting({
  id: "chat.toolsOpen",
  default: "per-tool",
  options: ["per-tool", "expanded", "collapsed"] as const,
  description:
    "Whether tool cards start open: as each tool's own setting says, all open, or all folded to their header line.",
  ui: ui("Tool cards", "Start state"),
});

export const CHAT_SETTINGS: readonly SettingDefinition[] = [
  userAlign,
  avatar,
  timestampWhen,
  timestampFormat,
  markdownSpacing,
  headingStyle,
  codeBorder,
  codeBackground,
  codeWrap,
  toolDensity,
  toolsOpen,
  toolActivity,
  markdownColors,
  showLinkUrl,
];

export interface ChatConfig {
  readonly userAlign: "auto" | "right" | "left";
  readonly avatar: "gem" | "initial" | "none";
  readonly timestampWhen: "always" | "hover";
  readonly timestampFormat: "time" | "date-time";
  readonly markdownSpacing: "tight" | "normal" | "loose";
  readonly headingStyle: "sized" | "bold" | "accent";
  readonly codeBorder: "none" | "line";
  readonly codeBackground: "card" | "sunk" | "none";
  readonly codeWrap: boolean;
  readonly toolDensity: "auto" | "compact" | "normal";
  readonly toolsOpen: "per-tool" | "expanded" | "collapsed";
  readonly toolActivity: "detailed" | "concise" | "hidden";
  readonly markdownColors: boolean;
  readonly showLinkUrl: "auto" | "always" | "never";
}

export function chatConfig(get: ReadSetting): ChatConfig {
  return {
    userAlign: get(userAlign),
    avatar: get(avatar),
    timestampWhen: get(timestampWhen),
    timestampFormat: get(timestampFormat),
    markdownSpacing: get(markdownSpacing),
    headingStyle: get(headingStyle),
    codeBorder: get(codeBorder),
    codeBackground: get(codeBackground),
    codeWrap: get(codeWrap),
    toolDensity: get(toolDensity),
    toolsOpen: get(toolsOpen),
    toolActivity: get(toolActivity),
    markdownColors: get(markdownColors),
    showLinkUrl: get(showLinkUrl),
  };
}
