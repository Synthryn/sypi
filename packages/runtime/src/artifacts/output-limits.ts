/** How much of one tool output the model sees inline, and how much of it is kept to page. */
export const DEFAULT_OUTPUT_LIMITS = Object.freeze({
  inlineBytes: 50 * 1024,
  inlineLines: 3000,
  maxBytes: 16 * 1024 * 1024,
});

let limits: { inlineBytes: number; inlineLines: number; maxBytes: number } = {
  ...DEFAULT_OUTPUT_LIMITS,
};

export const outputLimits = (): Readonly<typeof limits> => limits;

/** Sets the limits once at start; the launcher has already range-checked them. */
export function setOutputLimits(next: Partial<typeof limits>): void {
  limits = { ...limits, ...next };
}

/** Room kept for the marker so a cut result still fits the cap it was cut to. */
const MARKER_BYTES = 320;

export const headBytes = (text: string, bytes: number): string => {
  const raw = Buffer.from(text);
  if (raw.length <= bytes) return text;
  let end = bytes;
  while (end > 0 && ((raw[end] ?? 0) & 0xc0) === 0x80) end--;
  return raw.subarray(0, end).toString("utf8");
};

export const tailBytes = (text: string, bytes: number): string => {
  const raw = Buffer.from(text);
  if (raw.length <= bytes) return text;
  let start = raw.length - bytes;
  while (start < raw.length && ((raw[start] ?? 0) & 0xc0) === 0x80) start++;
  return raw.subarray(start).toString("utf8");
};

/**
 * Keeps the head and the tail of `value` within `maxBytes` and `maxLines` (lines end at `sep`),
 * joined by `note(omittedBytes, omittedLines)`. A value already within both is returned as is.
 */
export function cutMiddle(
  value: string,
  maxBytes: number,
  maxLines: number,
  sep: string,
  note: (omittedBytes: number, omittedLines: number) => string,
): string {
  const total = Buffer.byteLength(value);
  const lines = value.split(sep);
  if (total <= maxBytes && lines.length <= maxLines) return value;
  const budget = Math.max(0, maxBytes - MARKER_BYTES);
  const keepLines = Math.max(2, maxLines - 1);
  let head = value;
  let tail = "";
  if (lines.length > keepLines) {
    head = lines.slice(0, Math.ceil(keepLines / 2)).join(sep);
    tail = lines.slice(-Math.floor(keepLines / 2)).join(sep);
  }
  if (Buffer.byteLength(head) + Buffer.byteLength(tail) > budget) {
    const whole = tail === "" ? head : undefined;
    head = headBytes(whole ?? head, Math.ceil(budget / 2));
    tail = tailBytes(whole ?? tail, Math.floor(budget / 2));
  }
  const keptLines = head.split(sep).length + tail.split(sep).length;
  const omittedBytes = total - Buffer.byteLength(head) - Buffer.byteLength(tail);
  return `${head}${sep}${note(omittedBytes, Math.max(0, lines.length - keptLines))}${sep}${tail}`;
}
