export const RULES = [
  "passive",
  "weasel",
  "long-sentence",
  "repeated-word",
  "wordy",
  "terminology",
  "spelling",
] as const;
export type Rule = (typeof RULES)[number];

/** Package settings: which rules run, their limits, the project files and what the panel says. */
export interface Configuration {
  /** The rules that run. Spelling reads a wordlist and a dictionary file, so it is off until asked for. */
  readonly rules: readonly Rule[];
  /** A sentence with more words than this is reported. */
  readonly sentenceWords: number;
  /** Workspace JSON file `{ "preferred term": ["avoided", "spellings"] }`; empty turns the glossary off. */
  readonly glossaryPath: string;
  /** Workspace text file of accepted words, one per line, `#` for comments; empty turns it off. */
  readonly dictionaryPath: string;
  /** Words the weasel rule reports besides the built-in ones. */
  readonly extraWeaselWords: readonly string[];
  /** Most findings one check returns. */
  readonly maxFindings: number;
  /** Rows of the findings table. */
  readonly tableRows: number;
  /** Most bytes read from a workspace file. */
  readonly sampleBytes: number;
  readonly runLabel: string;
  readonly applyAllLabel: string;
  readonly copyLabel: string;
}

export const DEFAULT_GLOSSARY = ".sypi/prose-glossary.json";
export const DEFAULT_DICTIONARY = ".sypi/prose-dictionary.txt";

const DEFAULTS: Configuration = {
  rules: ["passive", "weasel", "long-sentence", "repeated-word", "wordy", "terminology"],
  sentenceWords: 30,
  glossaryPath: DEFAULT_GLOSSARY,
  dictionaryPath: DEFAULT_DICTIONARY,
  extraWeaselWords: [],
  maxFindings: 100,
  tableRows: 25,
  sampleBytes: 65_536,
  runLabel: "Check again",
  applyAllLabel: "Apply all suggestions",
  copyLabel: "Copy report",
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  sentenceWords: [8, 200],
  maxFindings: [1, 500],
  tableRows: [1, 60],
  sampleBytes: [1024, 1_048_576],
};
const PATHS = ["glossaryPath", "dictionaryPath"] as const;
const LABELS = ["runLabel", "applyAllLabel", "copyLabel"] as const;
const KNOWN = [...Object.keys(RANGES), ...PATHS, ...LABELS, "rules", "extraWeaselWords"];

const bad = (what: string): never => {
  throw new Error(`Invalid prose-lint configuration: ${what}`);
};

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
  for (const key of PATHS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 300 || /\p{Cc}/u.test(given))
      bad(`${key} must be a workspace path (or empty to turn it off)`);
    out[key] = (given as string).trim();
  }
  for (const key of LABELS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 60 || /[\r\n]/u.test(given))
      bad(`${key} must be single-line text of at most 60 characters`);
    out[key] = given;
  }
  const rules = input["rules"];
  if (rules !== undefined) {
    if (!Array.isArray(rules) || rules.some((rule) => !RULES.includes(rule as Rule)))
      bad(`rules must be a list of: ${RULES.join(", ")}`);
    out["rules"] = [...new Set(rules as Rule[])];
  }
  const weasel = input["extraWeaselWords"];
  if (weasel !== undefined) {
    if (
      !Array.isArray(weasel) ||
      weasel.length > 64 ||
      weasel.some((word) => typeof word !== "string" || !/^[\p{L}' -]{2,40}$/u.test(word.trim()))
    )
      bad("extraWeaselWords must be a list of at most 64 words or short phrases (letters only)");
    out["extraWeaselWords"] = (weasel as string[]).map((word) => word.trim().toLowerCase());
  }
  return out as unknown as Configuration;
}
