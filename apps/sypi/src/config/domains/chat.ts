import { boolSetting, choiceSetting, type SettingDefinition } from "../registry.ts";

const ui = (group: string, label: string) => ({ tab: "Chat", group, label });

const userAlign = choiceSetting({
  id: "chat.userAlign",
  default: "right",
  options: ["right", "left"] as const,
  description: "Which side your own messages sit on in the bubble style.",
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
  default: "card",
  options: ["card", "sunk", "none"] as const,
  description:
    "Fill behind fenced code: the card colour, the darker page colour, or none (code sits on the bubble).",
  ui: ui("Code blocks", "Background"),
});
const codeWrap = boolSetting({
  id: "chat.codeWrap",
  default: false,
  description: "Fold long code lines onto further rows instead of clipping them at the edge.",
  ui: ui("Code blocks", "Wrap long lines"),
});
const toolDensity = choiceSetting({
  id: "chat.toolDensity",
  default: "normal",
  options: ["compact", "normal"] as const,
  description: "Padding of tool cards: compact drops the vertical padding to keep rows on a phone.",
  ui: ui("Tool cards", "Density"),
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
];

export interface ChatConfig {
  readonly userAlign: "right" | "left";
  readonly avatar: "gem" | "initial" | "none";
  readonly timestampWhen: "always" | "hover";
  readonly timestampFormat: "time" | "date-time";
  readonly markdownSpacing: "tight" | "normal" | "loose";
  readonly headingStyle: "sized" | "bold" | "accent";
  readonly codeBorder: "none" | "line";
  readonly codeBackground: "card" | "sunk" | "none";
  readonly codeWrap: boolean;
  readonly toolDensity: "compact" | "normal";
  readonly toolsOpen: "per-tool" | "expanded" | "collapsed";
}

export function chatConfig(get: <T>(definition: SettingDefinition<T>) => T): ChatConfig {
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
  };
}
