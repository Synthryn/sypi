import { isAbsolute } from "node:path";
/** What the user sets in the package settings for `git`; every field is optional. */
export interface Settings {
  /** How long a read-only git command may run before it is killed. */
  timeoutSeconds: number;
  /** Most bytes of one git command's output kept. */
  maxOutputBytes: number;
  /** Characters of the staged diff the commit-message model sees. */
  commitDiffChars: number;
  /** Characters of the staged file list the commit-message model sees. */
  commitStatChars: number;
  /** Longest commit header (`type(scope): subject`). */
  commitHeaderLimit: number;
  /** Longest commit body a proposal may carry. */
  commitBodyLimit: number;
  /** Summarize a large staged diff in parts, then write the message from the summaries. */
  commitMapReduce: boolean;
  /** Staged diff size, in characters, above which it is summarized in parts. */
  commitMapReduceChars: number;
  /** How the staging screen first draws a file's changes. */
  stagingView: "split" | "inline" | "hunks";
  /** Hunks the staging screen shows at once. */
  stagingHunksPerPage: number;
  /** Work in the single git repository below a folder that is not one itself. */
  childRepoDiscovery: boolean;
  /** Other repositories the model may read as `@ref/<name>/<path>`, one `name=/absolute/path` per line or `;`. */
  references: string;
}

const DEFAULTS: Settings = {
  timeoutSeconds: 15,
  maxOutputBytes: 32_000,
  commitDiffChars: 8000,
  commitStatChars: 3000,
  commitHeaderLimit: 72,
  commitBodyLimit: 2000,
  commitMapReduce: true,
  commitMapReduceChars: 8000,
  stagingView: "split",
  stagingHunksPerPage: 3,
  childRepoDiscovery: true,
  references: "",
};

const REFERENCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/u;
/** The named repositories of the `references` setting; a malformed entry is refused, never skipped. */
export function parseReferences(text: string): Map<string, string> {
  const named = new Map<string, string>();
  for (const entry of text.split(/[\n;]/u).map((part) => part.trim())) {
    if (entry === "") continue;
    const at = entry.indexOf("=");
    const name = entry.slice(0, at);
    const path = entry.slice(at + 1).trim();
    if (at < 1 || !REFERENCE_NAME.test(name) || !isAbsolute(path) || path.includes("\0"))
      throw new Error(
        `Invalid git settings: references entry "${entry.slice(0, 80)}" must be name=/absolute/path`,
      );
    named.set(name, path);
  }
  return named;
}
// A host model turn takes 16384 characters; the diff and file list are bounded so the prompt fits.
const RANGES: Record<
  Exclude<keyof Settings, "commitMapReduce" | "stagingView" | "childRepoDiscovery" | "references">,
  readonly [number, number]
> = {
  timeoutSeconds: [1, 120],
  maxOutputBytes: [4000, 56_000],
  commitDiffChars: [2000, 11_000],
  commitStatChars: [500, 3000],
  commitHeaderLimit: [50, 120],
  commitBodyLimit: [200, 8000],
  commitMapReduceChars: [2000, 100_000],
  stagingHunksPerPage: [1, 8],
};

/** `null` means all defaults; anything unknown or out of range is refused, never guessed. */
export function settingsOf(value: unknown): Settings {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid git settings: expected an object");
  const given = value as Record<string, unknown>;
  for (const key of Object.keys(given))
    if (!(key in DEFAULTS)) throw new Error(`Invalid git settings: unknown setting "${key}"`);
  const settings = { ...DEFAULTS };
  const view = given["stagingView"];
  if (view !== undefined) {
    if (view !== "split" && view !== "inline" && view !== "hunks")
      throw new Error("Invalid git settings: stagingView must be split, inline or hunks");
    settings.stagingView = view;
  }
  for (const key of ["commitMapReduce", "childRepoDiscovery"] as const) {
    const flag = given[key];
    if (flag === undefined) continue;
    if (typeof flag !== "boolean")
      throw new Error(`Invalid git settings: ${key} must be true or false`);
    settings[key] = flag;
  }
  const references = given["references"];
  if (references !== undefined) {
    if (typeof references !== "string" || references.length > 1024)
      throw new Error("Invalid git settings: references must be text of at most 1024 characters");
    parseReferences(references);
    settings.references = references;
  }
  for (const key of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
    const item = given[key];
    if (item === undefined) continue;
    const [min, max] = RANGES[key];
    if (typeof item !== "number" || !Number.isSafeInteger(item) || item < min || item > max)
      throw new Error(`Invalid git settings: ${key} must be a whole number from ${min} to ${max}`);
    settings[key] = item;
  }
  return settings;
}

// Frames are handled one at a time, so the settings read for a frame hold until the next.
let current = DEFAULTS;
export const configure = (value: unknown): void => {
  current = settingsOf(value);
};
export const settings = (): Settings => current;
