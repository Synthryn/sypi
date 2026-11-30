import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "../../config/files.ts";
import { ICON_KEYS, type IconPack } from "./table.ts";

const known: ReadonlySet<string> = new Set(ICON_KEYS);

/** An icon pack from untrusted JSON, or the reasons it was refused. */
export function parseIconPack(input: unknown): { pack: IconPack } | { problems: string[] } {
  if (!isRecord(input)) return { problems: ["an icon pack must be a JSON object"] };
  const problems: string[] = [];
  const { id, name, icons } = input;
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]*$/u.test(id)) {
    problems.push("id must be lowercase letters, digits and dashes");
  }
  if (typeof name !== "string" || name === "") problems.push("name must be a non-empty string");
  if (!isRecord(icons)) problems.push("icons must be an object");
  else {
    for (const [key, glyph] of Object.entries(icons)) {
      if (!known.has(key)) problems.push(`icons.${key} is not a known icon`);
      else if (typeof glyph !== "string") problems.push(`icons.${key} must be a string`);
    }
  }
  return problems.length === 0 ? { pack: input as unknown as IconPack } : { problems };
}

/** Icon packs: every `*.json` in `directory`, one pack per file. A missing folder has none. */
export async function loadIconPacks(
  directory: string,
): Promise<{ packs: IconPack[]; problems: string[] }> {
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => name.endsWith(".json")).toSorted();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { packs: [], problems: [] };
    return {
      packs: [],
      problems: [`${directory}: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
  const packs: IconPack[] = [];
  const problems: string[] = [];
  for (const name of names) {
    try {
      const parsed = parseIconPack(JSON.parse(await readFile(join(directory, name), "utf8")));
      if ("pack" in parsed) packs.push(parsed.pack);
      else problems.push(...parsed.problems.map((problem) => `${name}: ${problem}`));
    } catch (error) {
      problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { packs, problems };
}
