/** The status line segments this package publishes; each is `statusline.segment.status-styles.<id>`. */
export const SEGMENTS = [
  "git",
  "clock",
  "battery",
  "cost",
  "model",
  "load",
  "versions",
  "focus",
] as const;
export type SegmentId = (typeof SEGMENTS)[number];

/** Package settings (Settings, Plugins); every field is optional. */
export interface Configuration {
  /** Segments that are shown and computed; any other segment does no work at all. */
  readonly segments: readonly SegmentId[];
  /** 24-hour clock instead of 12-hour with AM/PM. */
  readonly clock24h: boolean;
  /** Colour a segment by its state (dirty tree, low battery, high load, finished focus). */
  readonly tones: boolean;
  /** Fewest seconds between two reads of git, load and versions; the battery is read at most once a minute. */
  readonly refreshSeconds: number;
  /** Length of a focus session started without a number of minutes. */
  readonly focusMinutes: number;
}

export const DEFAULTS: Configuration = {
  segments: ["git", "model", "cost"],
  clock24h: true,
  tones: true,
  refreshSeconds: 15,
  focusMinutes: 25,
};

const KNOWN = new Set(["segments", "clock24h", "tones", "refreshSeconds", "focusMinutes"]);
const fail = (why: string) => new Error(`Invalid status-styles configuration: ${why}`);

function whole(value: unknown, key: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw fail(`${key} must be a whole number from ${min} to ${max}`);
  return value;
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const given = value as Record<string, unknown>;
  for (const key of Object.keys(given)) if (!KNOWN.has(key)) throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS } as {
    -readonly [K in keyof Configuration]: Configuration[K];
  };
  const list = given["segments"];
  if (list !== undefined) {
    if (
      !Array.isArray(list) ||
      !list.every((item) => (SEGMENTS as readonly unknown[]).includes(item))
    )
      throw fail(`segments must be a list of: ${SEGMENTS.join(", ")}`);
    out.segments = [...new Set(list as SegmentId[])];
  }
  for (const key of ["clock24h", "tones"] as const) {
    if (given[key] === undefined) continue;
    if (typeof given[key] !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given[key];
  }
  if (given["refreshSeconds"] !== undefined)
    out.refreshSeconds = whole(given["refreshSeconds"], "refreshSeconds", 5, 3600);
  if (given["focusMinutes"] !== undefined)
    out.focusMinutes = whole(given["focusMinutes"], "focusMinutes", 1, 180);
  return out;
}
