import type { SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const COPY_TEXT = textTable(
  "copy",
  { tab: "Interface", group: "Copy" },
  {
    hunk: [
      "copy hunk {n}",
      "Copy hunk button",
      "Button under an edit's diff that copies the new text of one hunk, without markers; {n} counts from 1. Empty leaves the buttons out.",
    ],
    code: [
      "copy {language} block {n}",
      "Copy code button",
      "Button under a message that copies one fenced code block exactly; {n} counts from 1 and {language} is the fence's language. Empty leaves the buttons out.",
    ],
  },
);

export const COPY_SETTINGS = Object.values(COPY_TEXT);

export type CopyConfig = TextValues<typeof COPY_TEXT>;

export function copyConfig(get: <T>(definition: SettingDefinition<T>) => T): CopyConfig {
  return textValues(COPY_TEXT, get);
}
