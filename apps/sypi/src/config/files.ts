import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { stringify } from "smol-toml";
import { SCOPES, type SettingsRegistry } from "./registry.ts";
import { locateKey, parseToml } from "./toml.ts";

/** A rejected file or value: where it is and what is wrong. `key` is empty for a whole-file error. */
export interface Problem {
  readonly file: string;
  readonly key: string;
  readonly line?: number;
  readonly message: string;
  /** The file could not be read or parsed, so none of what it says (sandbox, offline) is in force. */
  readonly unreadable?: true;
}

export const formatProblem = (problem: Problem): string =>
  `${problem.file}${problem.line === undefined ? "" : `:${problem.line}`}${problem.key === "" ? "" : ` [${problem.key}]`}: ${problem.message}`;

export interface Entry {
  readonly value: unknown;
  readonly file?: string;
  readonly line?: number;
}

const FILE_SCOPES = ["global", "project", "profile"] as const;
export type FileScope = (typeof FILE_SCOPES)[number];
/** Written by `set` for file layers; read last so the Settings screen wins inside its layer. */
export const MANAGED_FILE = "settings.toml";

export interface LayerPlaces {
  readonly home: string;
  readonly workspace?: string | undefined;
  readonly profile?: string | undefined;
  /** One file standing in for the whole global layer. */
  readonly globalFile?: string | undefined;
  /** `.sypi` folders above the workspace whose files sit under the workspace's own, farthest first. */
  readonly parents?: readonly string[] | undefined;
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

/** Ids that appeared, went or changed value between two winner maps. */
export function movedIds(before: Map<string, unknown>, after: Map<string, unknown>): Set<string> {
  const ids = new Set<string>();
  for (const [id, value] of after)
    if (!before.has(id) || !equal(value, before.get(id))) ids.add(id);
  for (const id of before.keys()) if (!after.has(id)) ids.add(id);
  return ids;
}

/** Every set setting's winning value, from the entries rather than from each definition: a start sets a handful of ~1000. */
export function winnersOf(
  live: ReadonlyMap<string, Entry>,
  files: ReadonlyMap<FileScope, ReadonlyMap<string, ReadonlyMap<string, Entry>>>,
): Map<string, unknown> {
  const winners = new Map<string, unknown>();
  for (const scope of SCOPES) {
    // Lowest layer first, a later file within a layer after an earlier one: the last write wins.
    if (scope === "live") for (const [id, entry] of live) winners.set(id, entry.value);
    else
      for (const entries of files.get(scope)?.values() ?? [])
        for (const [id, entry] of entries) winners.set(id, entry.value);
  }
  return winners;
}

/** The folder a file layer reads and `set` writes; `undefined` when the layer has none. */
export function layerDir(places: LayerPlaces, scope: FileScope): string | undefined {
  const { home, workspace, profile, globalFile } = places;
  if (scope === "global") return globalFile === undefined ? join(home, "config") : undefined;
  if (scope === "project") return workspace === undefined ? undefined : join(workspace, ".sypi");
  return profile === undefined ? undefined : join(home, "config", "profiles", profile);
}

/** A folder's `.toml` files, the managed file last. */
function tomlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".toml"))
    .toSorted(
      (a, b) => Number(a === MANAGED_FILE) - Number(b === MANAGED_FILE) || a.localeCompare(b),
    )
    .map((name) => join(dir, name));
}

/**
 * The `.sypi` folders of the folders above `workspace`, farthest first: up to the repository root
 * (the folder holding `.git`), or when there is none up to but not including the user's home
 * folder. The global config folder is never one of them.
 */
export function parentConfigDirs(
  workspace: string,
  globalHome: string,
  userHome: string,
): string[] {
  const ancestors: string[] = [];
  let found = false;
  for (let dir = workspace; ;) {
    if (existsSync(join(dir, ".git"))) {
      found = true;
      break;
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
    ancestors.push(dir);
  }
  // Without a repository root the walk stops below the user's home folder; outside home
  // there is no trusted ceiling (it would reach `/tmp`, `/`), so nothing is read.
  const home = ancestors.indexOf(userHome);
  const kept = found ? ancestors : home < 0 ? [] : ancestors.slice(0, home);
  return kept
    .map((dir) => join(dir, ".sypi"))
    .filter((dir) => dir !== globalHome)
    .toReversed();
}

/** The layer's files in precedence order (lowest first); the managed file last. */
export function layerFiles(places: LayerPlaces, scope: FileScope): string[] {
  if (scope === "global" && places.globalFile !== undefined) return [places.globalFile];
  const dir = layerDir(places, scope);
  if (dir === undefined) return [];
  const parents = scope === "project" ? (places.parents ?? []) : [];
  return [...parents, dir].flatMap(tomlFiles);
}

/**
 * How long after a folder's modification time a cached listing stays suspect: file systems stamp
 * folders from a coarse clock (a kernel tick on Linux, whole seconds on some), so a file added in
 * the same tick as the folder's last change leaves the stamp unchanged.
 */
const COARSE_CLOCK_MS = 2000;

/**
 * Size, modification time and inode of every layer file; an atomic replace changes the inode.
 * A layer's folders are listed again when one's own modification time moves (a file added or removed),
 * and on every stamp while that time is too recent to have caught every change.
 */
export class LayerStamp {
  readonly #listings = new Map<
    FileScope,
    { folder: string; settled: boolean; files: readonly string[] }
  >();

  stamp(places: LayerPlaces): string {
    const parts: string[] = [];
    for (const scope of FILE_SCOPES) {
      for (const file of this.#listing(places, scope)) {
        try {
          const stat = statSync(file);
          parts.push(`${file}:${stat.size}:${stat.mtimeMs}:${stat.ino}`);
        } catch {
          parts.push(`${file}:missing`);
        }
      }
    }
    return parts.join("|");
  }

  #listing(places: LayerPlaces, scope: FileScope): readonly string[] {
    const dir = layerDir(places, scope);
    const parents = scope === "project" ? (places.parents ?? []) : [];
    const listedAt = Date.now();
    let settled = true;
    const folder = (dir === undefined ? [] : [...parents, dir])
      .map((item) => {
        try {
          const stat = statSync(item);
          if (stat.mtimeMs > listedAt - COARSE_CLOCK_MS) settled = false;
          return `${item}:${stat.mtimeMs}:${stat.ino}`;
        } catch {
          return `${item}:missing`;
        }
      })
      .join("|");
    const cached = this.#listings.get(scope);
    if (cached?.settled === true && cached.folder === folder) return cached.files;
    const files = layerFiles(places, scope);
    this.#listings.set(scope, { folder, settled, files });
    return files;
  }
}

/** Settings that were replaced: a saved value is carried over to its replacements so a safety setting never quietly stops applying. */
const REPLACED_SETTINGS: Readonly<
  Record<string, (raw: unknown) => Record<string, string> | undefined>
> = {
  "edits.generatedFiles": (raw) =>
    raw === "off"
      ? { "edits.generatedNudge": "none", "edits.generatedBlock": "none" }
      : raw === "nudge"
        ? { "edits.generatedNudge": "both", "edits.generatedBlock": "none" }
        : raw === "block"
          ? { "edits.generatedNudge": "both", "edits.generatedBlock": "both" }
          : undefined,
  "layout.composition": (raw) =>
    raw === "full" ? { "ui.mode": "full" } : raw === "minimal" ? { "ui.mode": "zen" } : undefined,
  "statusline.clock24h": (raw) =>
    raw === true ? { "turns.clock": "24h" } : raw === false ? { "turns.clock": "12h" } : undefined,
};

/** Settings removed without a replacement: a saved value is reported once and the rest of its file still applies. */
const RETIRED_SETTINGS: Readonly<Record<string, true>> = {
  "environment.resizeScrollback": true,
  "extensionSources.more": true,
  "extensionSources.shown": true,
  "extensions.maxFiles": true,
  "extensions.moreFiles": true,
  "onboarding.importPreviewHints": true,
  "session.autoCompact": true,
  "session.compactThreshold": true,
  "session.compactThresholdTokens": true,
  "tools.spinnerMs": true,
};

/**
 * The settings of a file that parses, or `undefined` when it does not. A key that is not a setting, or
 * whose value is refused, is reported and dropped alone; a refused value keeps `previous`' one.
 */
export function readSettingsFile(
  registry: SettingsRegistry,
  scope: FileScope,
  file: string,
  problems: Problem[],
  previous?: ReadonlyMap<string, Entry>,
): Map<string, Entry> | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const message =
      (error as NodeJS.ErrnoException).code === "ENOENT" ? "file not found" : String(error);
    // A missing file holds no protection to lose.
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    problems.push({ file, key: "", message, ...(missing ? {} : { unreadable: true }) });
    return undefined;
  }
  const parsed = parseToml(text);
  if (!parsed.ok) {
    const { line, message } = parsed;
    problems.push({ file, key: "", line, message, unreadable: true });
    return undefined;
  }
  const entries = new Map<string, Entry>();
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
      const replace = definition === undefined ? REPLACED_SETTINGS[id] : undefined;
      if (replace !== undefined) {
        const carried = replace(raw);
        if (carried === undefined) {
          reject(
            group,
            key,
            `is no longer a setting and ${JSON.stringify(raw)} has no replacement`,
          );
          continue;
        }
        const line = locateKey(text, group, key);
        const applied: string[] = [];
        for (const [next, value] of Object.entries(carried)) {
          const target = registry.get(next);
          const [nextGroup = "", nextKey = ""] = next.split(".");
          const own = parsed.table[nextGroup];
          // A replacement the file sets itself wins, and one this layer may not hold stays unset.
          if (target === undefined || !target.scopes.includes(scope)) continue;
          if (isRecord(own) && nextKey in own) continue;
          const checked = target.parse(value);
          if ("error" in checked) continue;
          entries.set(next, {
            value: checked.value,
            file,
            ...(line === undefined ? {} : { line }),
          });
          applied.push(`${next} = "${value}"`);
        }
        reject(
          group,
          key,
          applied.length === 0
            ? `was replaced by ${Object.keys(carried).join(" and ")}; ignored`
            : `was replaced; read as ${applied.join(" and ")}`,
        );
      } else if (RETIRED_SETTINGS[id] === true) {
        reject(group, key, "is no longer a setting; ignored");
      } else if (definition === undefined) reject(group, key, "is not a setting");
      else if (!definition.scopes.includes(scope)) {
        // Only this key is dropped: a repository's file must not lose its other settings, and the Settings page shows the notice.
        reject(group, key, `cannot be set in ${scope} files; ignored`);
      } else {
        const checked = definition.parse(raw);
        if ("error" in checked) {
          reject(group, key, checked.error);
          const kept = previous?.get(id);
          if (kept !== undefined) entries.set(id, kept);
        } else {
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
  return entries;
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
    `# Written by the Settings screen; comments added here are not kept.\n${stringify(table)}\n`,
  );
  renameSync(temporary, file);
  return { ok: true };
}
