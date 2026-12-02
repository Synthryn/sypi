import type { SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const FAILURE_TEXT = textTable(
  "failures",
  { tab: "Text", group: "Failed requests" },
  {
    plain: [
      "The request failed: {reason}. Nothing was changed, so it is safe to send it again.",
      "Plain failure",
      "Shown on a failed turn that ran no tools; {reason} is what the provider said.",
    ],
    plainBare: [
      "The request failed. Nothing was changed, so it is safe to send it again.",
      "Plain failure without a reason",
      "Shown on a failed turn that ran no tools when the provider gave no reason.",
    ],
  },
);

export const FAILURE_SETTINGS = Object.values(FAILURE_TEXT);

export type FailureConfig = TextValues<typeof FAILURE_TEXT>;

export function failureConfig(get: <T>(definition: SettingDefinition<T>) => T): FailureConfig {
  return textValues(FAILURE_TEXT, get);
}
