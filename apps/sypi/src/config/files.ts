import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { stringify } from "smol-toml";
import type { SettingsRegistry } from "./registry.ts";
import { locateKey, parseToml } from "./toml.ts";

/** A rejected file or value: where it is and what is wrong. `key` is empty for a whole-file error. */
export interface Problem {
  readonly file: string;
  readonly key: string;
  readonly line?: number;
  readonly message: string;
}

export const formatProblem = (problem: Problem): string =>
  `${problem.file}${problem.line === undefined ? "" : `:${problem.line}`}${problem.key === "" ? "" : ` [${problem.key}]`}: ${problem.message}`;

export interface Entry {
  readonly value: unknown;
  readonly file?: string;
  readonly line?: number;
}

export const FILE_SCOPES = ["global", "project", "profile"] as const;
export type FileScope = (typeof FILE_SCOPES)[number];
/** Written by `set` for file layers; read last so the Settings screen wins inside its layer. */
export const MANAGED_FILE = "settings.toml";

export interface LayerPlaces {
  readonly home: string;
  readonly workspace?: string | undefined;
  readonly profile?: string | undefined;
  /** One file standing in for the whole global layer. */
  readonly globalFile?: string | undefined;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => equal(item, b[i]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => equal(a[key], b[key]));
  }
  return false;
}

/** The folder a file layer reads and `set` writes; `undefined` when the layer has none. */
export function layerDir(places: LayerPlaces, scope: FileScope): string | undefined {
  const { home, workspace, profile, globalFile } = places;
  if (scope === "global") return globalFile === undefined ? join(home, "config") : undefined;
  if (scope === "project") return workspace === undefined ? undefined : join(workspace, ".sypi");
  return profile === undefined ? undefined : join(home, "config", "profiles", profile);
}

/** The layer's files in precedence order (lowest first); the managed file last. */
export function layerFiles(places: LayerPlaces, scope: FileScope): string[] {
  if (scope === "global" && places.globalFile !== undefined) return [places.globalFile];
  const dir = layerDir(places, scope);
  if (dir === undefined || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".toml"))
    .toSorted(
      (a, b) => Number(a === MANAGED_FILE) - Number(b === MANAGED_FILE) || a.localeCompare(b),
    )
    .map((name) => join(dir, name));
}

/** Entries of a valid file, or `undefined` after reporting why it was rejected. */
export function readSettingsFile(
  registry: SettingsRegistry,
  scope: FileScope,
  file: string,
  problems: Problem[],
): Map<string, Entry> | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const message =
      (error as NodeJS.ErrnoException).code === "ENOENT" ? "file not found" : String(error);
    problems.push({ file, key: "", message });
    return undefined;
  }
  const parsed = parseToml(text);
  if (!parsed.ok) {
    problems.push({ file, key: "", line: parsed.line, message: parsed.message });
    return undefined;
  }
  const entries = new Map<string, Entry>();
  let before = problems.length;
  const reject = (group: string, key: string, message: string) => {
    const line = locateKey(text, group, key);
    problems.push({
      file,
      key: key === "" ? group : `${group}.${key}`,
      ...(line === undefined ? {} : { line }),
      message,
    });
  };
  for (const [group, table] of Object.entries(parsed.table)) {
    if (!isRecord(table)) {
      reject(group, "", "must be a table of settings");
      continue;
    }
    for (const [key, raw] of Object.entries(table)) {
      const id = `${group}.${key}`;
      const definition = registry.get(id);
      if (definition === undefined) reject(group, key, "is not a setting");
      else if (!definition.scopes.includes(scope)) {
        // Only this key is dropped: a repository's file must not lose its other settings, and the Settings page shows the notice.
        reject(group, key, `cannot be set in ${scope} files; ignored`);
        before += 1;
      } else {
        const checked = definition.parse(raw);
        if ("error" in checked) reject(group, key, checked.error);
        else {
          const line = locateKey(text, group, key);
          entries.set(id, {
            value: checked.value,
            file,
            ...(line === undefined ? {} : { line }),
          });
        }
      }
    }
  }
  return problems.length === before ? entries : undefined;
}

/** Edit the managed file of a layer in place and write it back atomically. */
export function writeManagedFile(
  places: LayerPlaces,
  scope: FileScope,
  edit: (table: Record<string, unknown>) => Record<string, unknown>,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  const dir = layerDir(places, scope);
  if (dir === undefined) return { ok: false, message: `the ${scope} layer has no folder to write` };
  const file = join(dir, MANAGED_FILE);
  let table: Record<string, unknown> = {};
  if (existsSync(file)) {
    const parsed = parseToml(readFileSync(file, "utf8"));
    if (!parsed.ok) {
      return { ok: false, message: `${file}:${parsed.line}: ${parsed.message}; fix it first` };
    }
    table = parsed.table;
  }
  table = edit(table);
  mkdirSync(dir, { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(
    temporary,
    `# Written by the Settings screen; edits here are kept.\n${stringify(table)}\n`,
  );
  renameSync(temporary, file);
  return { ok: true };
}
