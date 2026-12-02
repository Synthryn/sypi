import { homedir } from "node:os";
import { isAbsolute } from "node:path";

/** Package settings (profile editor, Plugins, Review package settings). */
export interface Configuration {
  /** Absolute folders (or `~/...`) that hold Markdown notes; each is a vault named by its folder name. */
  readonly vaults: readonly string[];
  /** Folder, inside a vault, where daily notes `YYYY-MM-DD.md` live; "" is the vault root. */
  readonly dailyFolder: string;
  /** Notes read per vault; a bigger vault is cut and the answer says so. */
  readonly maxNotes: number;
  /** Larger notes are skipped by whole-vault operations and refused when read. */
  readonly maxNoteBytes: number;
}

export const DEFAULTS: Configuration = {
  vaults: [],
  dailyFolder: "",
  maxNotes: 20000,
  maxNoteBytes: 1_048_576,
};

const fail = (why: string) => new Error(`Invalid vault configuration: ${why}`);
const RANGES = { maxNotes: [1, 200000], maxNoteBytes: [1024, 16 * 1024 * 1024] } as const;

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input))
    if (key !== "vaults" && key !== "dailyFolder" && !(key in RANGES)) throw fail(`unknown ${key}`);
  const vaults = input["vaults"] ?? DEFAULTS.vaults;
  if (
    !Array.isArray(vaults) ||
    vaults.length > 20 ||
    vaults.some((v) => typeof v !== "string" || v === "")
  )
    throw fail("vaults must be a list of up to 20 folder paths");
  const folders = (vaults as string[]).map((v) =>
    v === "~" || v.startsWith("~/") ? homedir() + v.slice(1) : v,
  );
  for (const folder of folders)
    if (!isAbsolute(folder)) throw fail(`${folder} is not an absolute path`);
  const daily = input["dailyFolder"] ?? DEFAULTS.dailyFolder;
  if (
    typeof daily !== "string" ||
    daily.startsWith("/") ||
    daily.split("/").some((part) => part === ".." || part === ".")
  )
    throw fail("dailyFolder must be a relative folder inside the vault");
  const result = { ...DEFAULTS, vaults: folders, dailyFolder: daily.replace(/\/+$/u, "") };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    "maxNotes" | "maxNoteBytes",
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    result[key] = given;
  }
  return result;
}
