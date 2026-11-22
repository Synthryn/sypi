import { textTable, textValues, type TextValues } from "../text-table.ts";
import type { SettingDefinition } from "../registry.ts";

const UI = { tab: "Text", group: "Switching sessions" } as const;

const SWITCHING_TEXT = textTable("switching", UI, {
  newName: [
    "New session",
    "New session name",
    "Name given to a session started with /new, under the profile of the one it leaves.",
  ],
  resumeFailed: [
    "Could not open that session: {reason}",
    "Resume failure",
    "Notice in the transcript when a session cannot be switched to; {reason} is the runtime's words.",
  ],
  newFailed: [
    "Could not start a session: {reason}",
    "New session failure",
    "Notice in the transcript when /new cannot start a session; {reason} is the runtime's words.",
  ],
  pluginFailed: [
    "{package}: {command} did not work: {reason}",
    "Plugin command failure",
    "Notice in the transcript when a plugin command the runtime accepted then failed or was refused; {package}, {command} and {reason} are filled in.",
  ],
});

export const SWITCHING_SETTINGS = Object.values(SWITCHING_TEXT);

export type SwitchingConfig = TextValues<typeof SWITCHING_TEXT>;

export function switchingConfig(get: <T>(definition: SettingDefinition<T>) => T): SwitchingConfig {
  return textValues(SWITCHING_TEXT, get);
}
