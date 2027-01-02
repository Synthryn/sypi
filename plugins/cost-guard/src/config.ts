import { isRecord } from "@synthryn/sypi/sdk/host";

/** What a model costs per million tokens, in US dollars. */
export interface Price {
  /** Exact model id, or a prefix ending in `*`. */
  readonly model: string;
  readonly input: number;
  readonly output: number;
  /** Per million cached input tokens; the input price when absent. */
  readonly cachedInput?: number;
}

/** Package settings (Settings > Plugins tab > Package settings > Cost guard settings); every field is optional. */
export interface Configuration {
  /** Whether usage is tracked and limits are enforced at all. */
  readonly enabled: boolean;
  /** Whether reaching a limit refuses the next model request (false: warn only). */
  readonly hardStop: boolean;
  /** Spend limits in the display currency; 0 means no limit. */
  readonly sessionLimit: number;
  readonly dailyLimit: number;
  readonly monthlyLimit: number;
  /** Token limits (input plus output); 0 means no limit. */
  readonly sessionTokenLimit: number;
  readonly dailyTokenLimit: number;
  readonly monthlyTokenLimit: number;
  /** Percentages of a limit that raise a warning, ascending; 100 always stops (when `hardStop`). */
  readonly warnThresholds: readonly number[];
  /** Whether crossing a threshold posts a notification. */
  readonly notify: boolean;
  /** Added to every limit of one session per press of "Raise limit". */
  readonly raiseAmount: number;
  readonly raiseTokens: number;
  /** Display currency: symbol, units per US dollar, decimals, and whether the symbol follows the number. */
  readonly currencySymbol: string;
  readonly currencyRate: number;
  readonly currencyDecimals: number;
  readonly symbolAfter: boolean;
  /** Per-model prices; a provider-reported cost always wins over these. */
  readonly prices: readonly Price[];
  /** Whether days and months follow UTC instead of local time. */
  readonly utc: boolean;
  /** Whether the tightest limit shows in the status line. */
  readonly statusSegment: boolean;
  /** Whether the segment is coloured by its level: warning at a threshold, danger at the limit. */
  readonly statusTone: boolean;
  /** Status line text with a limit: {glyph} {scope} {used} {limit} {percent}. */
  readonly segmentFormat: string;
  /** Status line text when no limit is set: {glyph} {scope} {used}. */
  readonly segmentFormatNoLimit: string;
  readonly glyphOk: string;
  readonly glyphWarn: string;
  readonly glyphStop: string;
  /** Panel bars: cells wide, filled cell, empty cell. */
  readonly barWidth: number;
  readonly barFull: string;
  readonly barEmpty: string;
  /** Models listed per period in the panel. */
  readonly modelsShown: number;
  /** Days of per-model history kept (months need up to 31). */
  readonly retainDays: number;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  hardStop: true,
  sessionLimit: 0,
  dailyLimit: 0,
  monthlyLimit: 0,
  sessionTokenLimit: 0,
  dailyTokenLimit: 0,
  monthlyTokenLimit: 0,
  warnThresholds: [80, 95],
  notify: true,
  raiseAmount: 5,
  raiseTokens: 500_000,
  currencySymbol: "$",
  currencyRate: 1,
  currencyDecimals: 2,
  symbolAfter: false,
  prices: [],
  utc: false,
  statusSegment: true,
  statusTone: true,
  segmentFormat: "{glyph} {scope} {used}/{limit} ({percent}%)",
  segmentFormatNoLimit: "{scope} {used}",
  glyphOk: "●",
  glyphWarn: "▲",
  glyphStop: "■",
  barWidth: 24,
  barFull: "█",
  barEmpty: "░",
  modelsShown: 8,
  retainDays: 62,
};

type Range = readonly [number, number];
type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const NUMBERS = {
  sessionLimit: [0, 1e9],
  dailyLimit: [0, 1e9],
  monthlyLimit: [0, 1e9],
  raiseAmount: [0, 1e9],
  currencyRate: [1e-6, 1e9],
} as const satisfies Partial<Record<NumberKey, Range>>;
const INTEGERS = {
  sessionTokenLimit: [0, 1e12],
  dailyTokenLimit: [0, 1e12],
  monthlyTokenLimit: [0, 1e12],
  raiseTokens: [0, 1e12],
  currencyDecimals: [0, 6],
  barWidth: [5, 60],
  modelsShown: [1, 20],
  retainDays: [31, 400],
} as const satisfies Partial<Record<NumberKey, Range>>;
const FLAGS = [
  "enabled",
  "hardStop",
  "notify",
  "symbolAfter",
  "utc",
  "statusSegment",
  "statusTone",
] as const;
const TEXTS = {
  currencySymbol: [0, 4],
  segmentFormat: [1, 120],
  segmentFormatNoLimit: [1, 120],
  glyphOk: [0, 4],
  glyphWarn: [0, 4],
  glyphStop: [0, 4],
  barFull: [1, 2],
  barEmpty: [1, 2],
} as const satisfies Partial<Record<keyof Configuration, Range>>;
const KNOWN = new Set([
  ...Object.keys(NUMBERS),
  ...Object.keys(INTEGERS),
  ...Object.keys(TEXTS),
  ...FLAGS,
  "warnThresholds",
  "prices",
]);

/** A setting the package does not take. */
export class SettingError extends Error {
  /** `off`: the same settings switch the package off, so nothing depends on the rest of them. */
  constructor(
    readonly why: string,
    readonly off = false,
  ) {
    super(`Invalid cost-guard configuration: ${why}`);
  }
}
const fail = (why: string) => new SettingError(why);
/**
 * Host JSON has no fractions, so a fractional amount is decimal text ("0.92"); whole numbers
 * may stay numbers. Nine decimals at most, so the value is exact enough for a price.
 */
const amount = (value: unknown, label: string, min: number, max: number): number => {
  const parsed =
    typeof value === "string" && /^(0|[1-9][0-9]{0,15})(\.[0-9]{1,9})?$/u.test(value)
      ? Number(value)
      : typeof value === "number" && Number.isSafeInteger(value)
        ? value
        : Number.NaN;
  if (!(parsed >= min && parsed <= max))
    throw fail(`${label} must be decimal text such as "0.92" from ${min} to ${max}`);
  return parsed;
};
const rate = (value: unknown, label: string) => amount(value, label, 0, 1e6);

function price(value: unknown): Price {
  if (!isRecord(value)) throw fail("each price must be an object");
  for (const key of Object.keys(value))
    if (!["model", "input", "output", "cachedInput"].includes(key))
      throw fail(`unknown price field ${key}`);
  const { model, input, output, cachedInput } = value;
  if (typeof model !== "string" || model.length === 0 || model.length > 200)
    throw fail("price model must be 1-200 characters");
  return {
    model,
    input: rate(input, `${model} input`),
    output: rate(output, `${model} output`),
    ...(cachedInput === undefined
      ? {}
      : { cachedInput: rate(cachedInput, `${model} cachedInput`) }),
  };
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (!isRecord(value)) throw fail("expected an object");
  try {
    return parse(value);
  } catch (error) {
    if (error instanceof SettingError && value["enabled"] === false)
      throw new SettingError(error.why, true);
    throw error;
  }
}

function parse(value: Record<string, unknown>): Configuration {
  for (const key of Object.keys(value)) if (!KNOWN.has(key)) throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(NUMBERS) as [NumberKey, Range][]) {
    const given = value[key];
    if (given === undefined) continue;
    out[key] = amount(given, key, min, max);
  }
  for (const [key, [min, max]] of Object.entries(INTEGERS) as [NumberKey, Range][]) {
    const given = value[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of FLAGS) {
    const given = value[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  for (const [key, [min, max]] of Object.entries(TEXTS) as [keyof typeof TEXTS, Range][]) {
    const given = value[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length < min || given.length > max)
      throw fail(`${key} must be ${min}-${max} characters`);
    out[key] = given;
  }
  const thresholds = value["warnThresholds"];
  if (thresholds !== undefined) {
    if (
      !Array.isArray(thresholds) ||
      thresholds.length > 8 ||
      !thresholds.every(
        (item) => typeof item === "number" && Number.isInteger(item) && item >= 1 && item <= 99,
      )
    )
      throw fail("warnThresholds must be up to 8 whole percentages from 1 to 99");
    out["warnThresholds"] = [...new Set(thresholds as number[])].toSorted((a, b) => a - b);
  }
  const prices = value["prices"];
  if (prices !== undefined) {
    if (!Array.isArray(prices) || prices.length > 64)
      throw fail("prices must be a list of at most 64");
    out["prices"] = prices.map(price);
  }
  return out;
}
