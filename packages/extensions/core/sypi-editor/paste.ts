import { createHash } from "node:crypto";

export const BRACKETED_PASTE_START = "\x1b[200~";
export const BRACKETED_PASTE_END = "\x1b[201~";
export const LONG_PASTE_MAX_LINES = 10;
export const LONG_PASTE_MAX_CHARS = 1_000;

const CSI_U_CONTROL_PASTE = new RegExp(`${String.fromCharCode(27)}\\[(\\d+);5u`, "gu");

export function extractBracketedPaste(data: string): string | undefined {
  if (!data.startsWith(BRACKETED_PASTE_START) || !data.endsWith(BRACKETED_PASTE_END)) {
    return undefined;
  }
  return data.slice(BRACKETED_PASTE_START.length, -BRACKETED_PASTE_END.length);
}

export function normalizePastedText(text: string): string {
  const decoded = text.replace(CSI_U_CONTROL_PASTE, (match: string, code: string) => {
    const codePoint = Number(code);
    if (codePoint >= 97 && codePoint <= 122) return String.fromCharCode(codePoint - 96);
    if (codePoint >= 65 && codePoint <= 90) return String.fromCharCode(codePoint - 64);
    return match;
  });

  return decoded
    .replace(/\r\n/gu, "\n")
    .replace(/\r/gu, "\n")
    .replace(/\t/gu, "    ")
    .split("")
    .filter((character) => character === "\n" || character.charCodeAt(0) >= 32)
    .join("");
}

export function isLongPaste(text: string): boolean {
  return text.split("\n").length > LONG_PASTE_MAX_LINES || text.length > LONG_PASTE_MAX_CHARS;
}

export function fingerprint(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
