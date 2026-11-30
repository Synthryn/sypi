/** Package settings: where the tours live and how the panel draws a step. */
export interface Configuration {
  /** The workspace folder holding the tour files. */
  readonly toursFolder: string;
  /** Most code lines one step shows. */
  readonly excerptLines: number;
  /** Lines shown above and below the highlighted range. */
  readonly contextLines: number;
  /** Shows the row of progress dots. */
  readonly showDots: boolean;
  /** Shows the progress bar where the client draws one. */
  readonly showProgress: boolean;
  readonly nextLabel: string;
  readonly backLabel: string;
  readonly openLabel: string;
}

const DEFAULTS: Configuration = {
  toursFolder: ".sypi/tours",
  excerptLines: 16,
  contextLines: 3,
  showDots: true,
  showProgress: true,
  nextLabel: "Next",
  backLabel: "Back",
  openLabel: "Open in editor",
};
type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  excerptLines: [3, 80],
  contextLines: [0, 20],
};
const SWITCHES = ["showDots", "showProgress"] as const;
const LABELS = ["nextLabel", "backLabel", "openLabel"] as const;
const KNOWN = ["toursFolder", ...Object.keys(RANGES), ...SWITCHES, ...LABELS];

function bad(what: string): never {
  throw new Error(`Invalid code-tour configuration: ${what}`);
}

/** The settings object, or the defaults while nothing is set. */
export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      bad(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of SWITCHES) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") bad(`${key} must be true or false`);
    out[key] = given;
  }
  for (const key of LABELS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given === "" || given.length > 40 || /[\r\n]/u.test(given))
      bad(`${key} must be single-line text of 1 to 40 characters`);
    out[key] = given;
  }
  const folder = input["toursFolder"];
  if (folder !== undefined) {
    if (
      typeof folder !== "string" ||
      folder.length === 0 ||
      folder.length > 100 ||
      folder.includes("\0") ||
      folder.startsWith("/") ||
      folder.split(/[\\/]/u).includes("..")
    )
      bad("toursFolder must be a folder inside the workspace, such as .sypi/tours");
    out["toursFolder"] = folder.replace(/\/+$/u, "");
  }
  return out;
}
