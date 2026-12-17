import { choiceSetting, type SettingDefinition } from "../registry.ts";

const ui = (label: string) => ({ tab: "Chat", group: "Zen messages", label });

/** Each default is Zen's own look; `inherit` hands the aspect to the setting the full view reads. */
const roleLine = choiceSetting({
  id: "transcript.zenRoleLine",
  default: "inherit",
  options: ["off", "inherit"] as const,
  description:
    "A plain line over each message in the zen interface. off draws none; inherit shows the author mark (chat.avatar) and name (transcript.roleLabels).",
  ui: ui("Author line"),
});
const timestamps = choiceSetting({
  id: "transcript.zenTimestamps",
  default: "inherit",
  options: ["off", "inherit"] as const,
  description:
    "A dim line under each message in the zen interface. off draws none; inherit shows what the turn headers show (turns.timestamps, chat.timestampFormat). A time shown only on hover is left out: nothing can be hovered once written to the terminal.",
  ui: ui("Time line"),
});
export const ZEN_MESSAGES_SETTINGS: readonly SettingDefinition[] = [roleLine, timestamps];

export interface ZenMessagesConfig {
  readonly roleLine: "off" | "inherit";
  readonly timestamps: "off" | "inherit";
}

export function zenMessagesConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ZenMessagesConfig {
  return {
    roleLine: get(roleLine),
    timestamps: get(timestamps),
  };
}
