import type { SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const FAILURE_TEXT = textTable(
  "failures",
  { group: "Failed requests" },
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
    interruptedTitle: [
      "Interrupted by a crash",
      "Interrupted turn title",
      "Title of the card shown for the last turn of a reopened session that a crash cut off before it finished.",
    ],
    interruptedLabel: [
      "Continue the interrupted turn",
      "Continue interrupted turn button",
      "Button on the interrupted-turn card that starts a new turn telling the model what was cut off. Nothing resumes until it is pressed; empty hides the button.",
    ],
    interruptedDismissLabel: [
      "Dismiss",
      "Dismiss interrupted turn button",
      "Button on the interrupted-turn card that hides the offer for that turn; empty hides the button.",
    ],
    interruptedPrompt: [
      "My previous turn was interrupted by a crash before it finished.{tools} Do not repeat any of those calls blindly: check the current state first, then continue the work.",
      "Interrupted turn message",
      "Message the continue button sends. {tools} becomes the list of tool calls with no recorded result (their outcome is unknown, so they are never retried), or nothing when there were none.",
    ],
  },
);

export const FAILURE_SETTINGS = Object.values(FAILURE_TEXT);

export type FailureConfig = TextValues<typeof FAILURE_TEXT>;

export function failureConfig(get: <T>(definition: SettingDefinition<T>) => T): FailureConfig {
  return textValues(FAILURE_TEXT, get);
}
