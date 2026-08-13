import { createHash } from "node:crypto";

export const BRACKETED_PASTE_START = "\x1b[200~";
export const BRACKETED_PASTE_END = "\x1b[201~";
export const LONG_PASTE_MAX_LINES = 10;
export const LONG_PASTE_MAX_CHARS = 1_000;

const CSI_U_CONTROL_PASTE = new RegExp(`${String.fromCharCode(27)}\\[(\\d+);5u`, "gu");
// oxlint-disable-next-line no-control-regex -- these are exactly the paste controls being normalized
const PASTE_NORMALIZATION = /\r\n?|\t|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu;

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

  return decoded.replace(PASTE_NORMALIZATION, (match) => {
    if (match === "\t") return "    ";
    return match.charCodeAt(0) === 13 ? "\n" : "";
  });
}

export function isLongPaste(text: string): boolean {
  if (text.length > LONG_PASTE_MAX_CHARS) return true;
  let newline = -1;
  for (let count = 0; count < LONG_PASTE_MAX_LINES; count += 1) {
    newline = text.indexOf("\n", newline + 1);
    if (newline === -1) return false;
  }
  return true;
}

export function fingerprint(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
