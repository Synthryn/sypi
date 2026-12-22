/** The store holds at most this many records. */
export const STORE_RECORDS = 128;
/** Time one model call may need (the runtime's 20 s default cap) with margin. */
export const STEP_MS = 22_000;

const encoder = new TextEncoder();
export const bytes = (text: string) => encoder.encode(text).length;

/** Cuts to at most `limit` bytes without splitting a character. */
export function clipBytes(text: string, limit: number): string {
  let out = "";
  for (const char of text) {
    if (bytes(out + char) > limit) break;
    out += char;
  }
  return out;
}

export const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
