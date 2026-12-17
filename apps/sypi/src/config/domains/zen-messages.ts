import { choiceSetting, type SettingDefinition } from "../registry.ts";

const ui = (label: string) => ({ tab: "Chat", group: "Zen messages", label });

/** Each default is Zen's own look; `inherit` hands the aspect to the setting the full view reads. */
const userAlign = choiceSetting({
  id: "transcript.zenUserAlign",
  default: "left",
  options: ["left", "right", "inherit"] as const,
  description:
    "Which side your own message block sits on in the zen interface. inherit follows chat.userAlign.",
  ui: ui("Your messages"),
});
const bubbleWidth = choiceSetting({
  id: "transcript.zenBubbleWidth",
  default: "full",
  options: ["full", "inherit"] as const,
  description:
    "Widest your message block grows in the zen interface. full fills the row; inherit follows transcript.bubbleWidth.",
  ui: ui("Message width"),
});
const roleLine = choiceSetting({
  id: "transcript.zenRoleLine",
  default: "off",
  options: ["off", "inherit"] as const,
  description:
    "A plain line over each message in the zen interface. off draws none; inherit shows the author mark (chat.avatar) and name (transcript.roleLabels).",
  ui: ui("Author line"),
});
const timestamps = choiceSetting({
  id: "transcript.zenTimestamps",
  default: "off",
  options: ["off", "inherit"] as const,
  description:
    "A dim line under each message in the zen interface. off draws none; inherit shows what the turn headers show (turns.timestamps, chat.timestampFormat). A time shown only on hover is left out: nothing can be hovered once written to the terminal.",
  ui: ui("Time line"),
});
const gutter = choiceSetting({
  id: "transcript.zenGutter",
  default: "none",
  options: ["none", "inherit"] as const,
  description:
    "Empty columns at each side of the conversation in the zen interface. none touches the edges; inherit follows transcript.gutter.",
  ui: ui("Side margin"),
});

export const ZEN_MESSAGES_SETTINGS: readonly SettingDefinition[] = [
  userAlign,
  bubbleWidth,
  roleLine,
  timestamps,
  gutter,
];

export interface ZenMessagesConfig {
  readonly userAlign: "left" | "right" | "inherit";
  readonly bubbleWidth: "full" | "inherit";
  readonly roleLine: "off" | "inherit";
  readonly timestamps: "off" | "inherit";
  readonly gutter: "none" | "inherit";
}

export function zenMessagesConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ZenMessagesConfig {
  return {
    userAlign: get(userAlign),
    bubbleWidth: get(bubbleWidth),
    roleLine: get(roleLine),
    timestamps: get(timestamps),
    gutter: get(gutter),
  };
}
