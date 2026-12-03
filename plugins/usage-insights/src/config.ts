/** What a model costs per million tokens, in US dollars; used only when the provider reports no cost. */
export interface Price {
  /** Exact model id, or a prefix ending in `*`. */
  readonly model: string;
  readonly input: number;
  readonly output: number;
  /** Per million cached input tokens; the input price when absent. */
  readonly cachedInput?: number;
}

/** Package settings (Settings > Plugins tab > Package settings > Usage insights settings); every field is optional. */
export interface Configuration {
  /** Whether usage is recorded at all. */
  readonly enabled: boolean;
  /** Days of history kept; older days are dropped as new ones arrive. */
  readonly retainDays: number;
  /** Whether days follow UTC instead of local time. */
  readonly utc: boolean;
  /** Colours of the chart pictures; the host does not tell a package its theme. */
  readonly theme: "dark" | "light";
  readonly imageWidth: number;
  /** Models listed in the model mix and the filter. */
  readonly modelsShown: number;
  /** Workspace-relative folder the exports are written to. */
  readonly exportFolder: string;
  /** Tokens (input and output) a day the status line's quota segment counts against; 0 shows no quota. */
  readonly dailyTokenLimit: number;
  readonly prices: readonly Price[];
}

export const DEFAULTS: Configuration = {
  enabled: true,
  retainDays: 90,
  utc: false,
  theme: "dark",
  imageWidth: 720,
  modelsShown: 6,
  exportFolder: ".sypi/usage",
  dailyTokenLimit: 0,
  prices: [],
};

const fail = (why: string) => new Error(`Invalid usage-insights configuration: ${why}`);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Host JSON has no fractions: a fractional price is decimal text ("2.5"), a whole one may be a number. */
const rate = (value: unknown, label: string): number => {
  const parsed =
    typeof value === "string" && /^(0|[1-9][0-9]{0,15})(\.[0-9]{1,9})?$/u.test(value)
      ? Number(value)
      : typeof value === "number" && Number.isSafeInteger(value)
        ? value
        : Number.NaN;
  if (!(parsed >= 0 && parsed <= 1e6))
    throw fail(`${label} must be decimal text such as "2.5" from 0 to 1000000`);
  return parsed;
};

function price(value: unknown): Price {
  if (!isObject(value)) throw fail("each price must be an object");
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

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const INTEGERS: Readonly<Record<NumberKey, readonly [number, number]>> = {
  retainDays: [7, 730],
  dailyTokenLimit: [0, 1_000_000_000_000],
  imageWidth: [480, 1200],
  modelsShown: [3, 12],
};

/** A folder inside the workspace: relative, no `..`, no control characters. */
const folder = (value: unknown): string => {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 200 ||
    value.startsWith("/") ||
    value.includes("\\") ||
    // oxlint-disable-next-line no-control-regex -- refusing control characters is the point
    /[\u0000-\u001f]/u.test(value) ||
    value.split("/").some((part) => part === ".." || part === "")
  )
    throw fail("exportFolder must be a relative folder inside the workspace, such as .sypi/usage");
  return value;
};

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (!isObject(value)) throw fail("expected an object");
  const known = new Set([
    "enabled",
    "utc",
    "theme",
    "exportFolder",
    "prices",
    ...Object.keys(INTEGERS),
  ]);
  for (const key of Object.keys(value)) if (!known.has(key)) throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const key of ["enabled", "utc"] as const) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = value[key];
  }
  for (const [key, [min, max]] of Object.entries(INTEGERS) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = value[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  if (value["theme"] !== undefined) {
    if (value["theme"] !== "dark" && value["theme"] !== "light")
      throw fail("theme must be dark or light");
    out["theme"] = value["theme"];
  }
  if (value["exportFolder"] !== undefined) out["exportFolder"] = folder(value["exportFolder"]);
  const prices = value["prices"];
  if (prices !== undefined) {
    if (!Array.isArray(prices) || prices.length > 64)
      throw fail("prices must be a list of at most 64");
    out["prices"] = prices.map(price);
  }
  return out;
}
