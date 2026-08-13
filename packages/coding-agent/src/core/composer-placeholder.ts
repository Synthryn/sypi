import { stripAnsi } from "../utils/ansi.ts";

export const DEFAULT_COMPOSER_PLACEHOLDER = "Ask anything, edit files, run tools";

/** Keep user-authored composer chrome inert and on one terminal row. */
export function normalizeComposerPlaceholder(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let inert = "";
  for (const character of stripAnsi(value)) {
    const codePoint = character.codePointAt(0) ?? 0;
    inert += codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f) ? " " : character;
  }
  const normalized = inert.replace(/ +/gu, " ").trim();
  return normalized === "" ? undefined : normalized;
}
