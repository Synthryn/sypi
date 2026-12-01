/** `value` cut to `limit` characters, the last one an ellipsis; shorter text comes back unchanged. */
export const clip = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;

/** `text` on one line: every run of whitespace becomes a single space, the ends trimmed. */
export const oneLine = (text: string): string => text.replaceAll(/\s+/gu, " ").trim();

/** `text` on one line, then clipped to `limit` characters. */
export const clipLine = (text: string, limit: number): string => clip(oneLine(text), limit);

/** "1 file", "2 files"; pass `many` for an irregular plural ("1 match", "2 matches"). */
export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

/** A plain object: not null, not an array. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
