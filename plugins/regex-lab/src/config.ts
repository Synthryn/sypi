/** A pattern the person (or the settings) keeps in the library. */
export interface LibraryEntry {
  readonly name: string;
  readonly pattern: string;
  readonly flags: string;
  readonly description: string;
}

/** Package settings: every choice about what the panel shows, says and does. */
export interface Configuration {
  /** Longest a single run may take before it is stopped, in milliseconds. */
  readonly timeoutMs: number;
  /** Most matches one run collects. */
  readonly maxMatches: number;
  /** Rows of the matches table. */
  readonly tableRows: number;
  /** Most bytes read from a workspace file used as the sample. */
  readonly sampleBytes: number;
  /** Characters of the sample the highlighted preview shows. */
  readonly previewChars: number;
  /** Unchanged lines around each change in the replace preview. */
  readonly diffContext: number;
  /** Characters of the replace preview. */
  readonly diffChars: number;
  /** The flags a new session starts with. */
  readonly defaultFlags: string;
  /** Lists every match even when the `g` flag is missing. */
  readonly forceGlobal: boolean;
  /** Shows the token-by-token explanation. */
  readonly showExplanation: boolean;
  /** Shows the Groups column of the matches table. */
  readonly showGroups: boolean;
  /** Shows the ReDoS warnings. */
  readonly riskWarning: boolean;
  /** Offers the built-in pattern library. */
  readonly builtinLibrary: boolean;
  /** Patterns of your own, offered after the built-in ones. */
  readonly library: readonly LibraryEntry[];
  /** The text put before and after a match in the highlighted preview. */
  readonly markOpen: string;
  readonly markClose: string;
  readonly runLabel: string;
  readonly applyLabel: string;
  readonly copyLabel: string;
}

export const FLAG_LETTERS = "dgimsuvy";

const DEFAULTS: Configuration = {
  timeoutMs: 1000,
  maxMatches: 100,
  tableRows: 20,
  sampleBytes: 65_536,
  previewChars: 1500,
  diffContext: 2,
  diffChars: 8000,
  defaultFlags: "g",
  forceGlobal: true,
  showExplanation: true,
  showGroups: true,
  riskWarning: true,
  builtinLibrary: true,
  library: [],
  markOpen: "«",
  markClose: "»",
  runLabel: "Run",
  applyLabel: "Apply replace to file",
  copyLabel: "Copy regex",
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  timeoutMs: [20, 10_000],
  maxMatches: [1, 200],
  tableRows: [1, 60],
  sampleBytes: [1024, 1_048_576],
  previewChars: [100, 8000],
  diffContext: [0, 10],
  diffChars: [500, 16_000],
};
const SWITCHES = [
  "forceGlobal",
  "showExplanation",
  "showGroups",
  "riskWarning",
  "builtinLibrary",
] as const;
const MARKS = ["markOpen", "markClose"] as const;
const LABELS = ["runLabel", "applyLabel", "copyLabel"] as const;
const KNOWN = [...Object.keys(RANGES), ...SWITCHES, ...MARKS, ...LABELS, "defaultFlags", "library"];
export const MAX_LIBRARY = 32;

const bad = (what: string): never => {
  throw new Error(`Invalid regex-lab configuration: ${what}`);
};

/** The syntax problem of a pattern with its flags, or undefined when it is valid. */
export function syntaxError(pattern: string, flags: string): string | undefined {
  const flagProblem = flagsError(flags);
  if (flagProblem !== undefined) return flagProblem;
  try {
    void new RegExp(pattern, flags);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

/** Whether the flags are known letters, each once, and not both `u` and `v`. */
export const flagsError = (flags: string): string | undefined => {
  for (const letter of flags)
    if (!FLAG_LETTERS.includes(letter)) return `Unknown flag “${letter}”; use ${FLAG_LETTERS}.`;
  if (new Set(flags).size !== flags.length) return "A flag is given twice.";
  if (flags.includes("u") && flags.includes("v")) return "The u and v flags cannot be combined.";
  return undefined;
};

function entryOf(value: unknown, at: number): LibraryEntry {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return bad(`library[${at}] must be an object`);
  const item = value as Record<string, unknown>;
  for (const key of Object.keys(item))
    if (!["name", "pattern", "flags", "description"].includes(key))
      bad(`library[${at}] has unknown ${key}`);
  const { name, pattern, flags = "", description = "" } = item;
  if (typeof name !== "string" || name.trim() === "" || name.length > 48 || /[\r\n]/u.test(name))
    bad(`library[${at}].name must be 1 to 48 characters on one line`);
  if (typeof pattern !== "string" || pattern === "" || pattern.length > 500)
    bad(`library[${at}].pattern must be 1 to 500 characters`);
  if (typeof flags !== "string" || flags.length > 8 || flagsError(flags) !== undefined)
    bad(`library[${at}].flags must be regular expression flags`);
  if (typeof description !== "string" || description.length > 200 || /[\r\n]/u.test(description))
    bad(`library[${at}].description must be short single-line text`);
  const problem = syntaxError(pattern as string, flags as string);
  if (problem !== undefined) bad(`library[${at}] is not a valid pattern: ${problem.slice(0, 120)}`);
  return {
    name: (name as string).trim(),
    pattern: pattern as string,
    flags: flags as string,
    description: description as string,
  };
}

/** The settings object, or the defaults while nothing is set. */
export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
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
  for (const key of [...MARKS, ...LABELS]) {
    const given = input[key];
    if (given === undefined) continue;
    const longest = (MARKS as readonly string[]).includes(key) ? 8 : 60;
    if (typeof given !== "string" || given.length > longest || /[\r\n]/u.test(given))
      bad(`${key} must be single-line text of at most ${longest} characters`);
    out[key] = given;
  }
  const flags = input["defaultFlags"];
  if (flags !== undefined) {
    if (typeof flags !== "string" || flags.length > 8 || flagsError(flags) !== undefined)
      bad("defaultFlags must be regular expression flags such as g or gi");
    out["defaultFlags"] = flags;
  }
  const library = input["library"];
  if (library !== undefined) {
    if (!Array.isArray(library) || library.length > MAX_LIBRARY)
      bad(`library must be a list of at most ${MAX_LIBRARY} patterns`);
    out["library"] = (library as unknown[]).map(entryOf);
  }
  return out as unknown as Configuration;
}
