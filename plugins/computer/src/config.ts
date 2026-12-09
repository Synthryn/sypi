/** Package settings (Settings > Plugins > Package settings > Computer use settings). Every behaviour is a setting; risky ones are off. */
export interface Configuration {
  /** Whether the model may list windows and displays, take screenshots and read the accessibility tree (tool `computer.read`). */
  readonly allowRead: boolean;
  /** Whether the model may read the clipboard, which can hold passwords and private text. */
  readonly allowClipboardRead: boolean;
  /** Whether the model may click, type, press keys, scroll, drag and write the clipboard (tool `computer.control`). */
  readonly allowControl: boolean;
  /** Whether a status line shows in the session panel while an action runs. */
  readonly indicator: boolean;
  /** Most actions one control call may queue. */
  readonly maxActions: number;
  /** Milliseconds between queued actions, so a person can still reach the cancel key. */
  readonly pauseMs: number;
  /** Longest text one type or clipboard-write action may carry. */
  readonly maxTextChars: number;
  /** Longest clipboard text returned to the model. */
  readonly clipboardChars: number;
  /** Deepest accessibility tree level returned. */
  readonly treeDepth: number;
  /** Most accessibility elements returned. */
  readonly treeNodes: number;
  /** Most characters of accessibility tree returned. */
  readonly treeChars: number;
  /** Longest side, in pixels, of a returned screenshot. */
  readonly imageMaxPixels: number;
  /** Seconds one program (screencapture, osascript) may run. */
  readonly timeoutSeconds: number;
}

export const DEFAULTS: Configuration = {
  allowRead: false,
  allowClipboardRead: false,
  allowControl: false,
  indicator: true,
  maxActions: 20,
  pauseMs: 150,
  maxTextChars: 2000,
  clipboardChars: 4000,
  treeDepth: 6,
  treeNodes: 300,
  treeChars: 12_000,
  imageMaxPixels: 1280,
  timeoutSeconds: 30,
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
export const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  maxActions: [1, 50],
  pauseMs: [0, 5000],
  maxTextChars: [1, 10_000],
  clipboardChars: [100, 16_000],
  treeDepth: [1, 20],
  treeNodes: [10, 2000],
  treeChars: [500, 16_000],
  imageMaxPixels: [200, 2000],
  timeoutSeconds: [3, 120],
};
const FLAGS = ["allowRead", "allowClipboardRead", "allowControl", "indicator"] as const;

const fail = (why: string) => new Error(`Invalid computer configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input))
    if (!(key in RANGES) && !FLAGS.some((flag) => flag === key)) throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  return out;
}
