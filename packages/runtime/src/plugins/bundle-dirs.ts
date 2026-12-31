import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

/**
 * Reads plugin bundles laid out as folders: `.claude-plugin/plugin.json` describes one bundle and
 * `.claude-plugin/marketplace.json` lists several that sit in folders under the same root. Reading is
 * only reading: nothing here runs a command or connects anywhere. What a bundle would run is listed
 * (`hooks`, `mcpServers`) so a person can review it before agreeing to it.
 */

const MANIFEST_DIR = ".claude-plugin";
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u;
const MAX_JSON_BYTES = 256 * 1024;
const MAX_TEXT_BYTES = 16 * 1024;
const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "Stop"] as const;
export type BundleHookEvent = (typeof HOOK_EVENTS)[number];

export interface BundleHook {
  readonly event: BundleHookEvent;
  readonly command: string;
  readonly timeoutSeconds: number;
}
type BundleMcpServer =
  | {
      readonly name: string;
      readonly kind: "stdio";
      readonly command: string;
      readonly argv: readonly string[];
      /** Variables the bundle sets for the server; review shows all, a secret-looking value masked. */
      readonly env: Readonly<Record<string, string>>;
    }
  | { readonly name: string; readonly kind: "remote"; readonly url: string };
interface BundleSkill {
  readonly name: string;
  readonly description: string;
}

export interface Bundle {
  /** `name`, or `name@marketplace` for a bundle a marketplace lists. */
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  /** The real path of the bundle's folder. */
  readonly directory: string;
  /** Folders of `*.md` files that become saved prompts once the bundle is agreed to (commands, then rules). */
  readonly promptDirectories: readonly string[];
  readonly commands: readonly string[];
  readonly rules: readonly string[];
  /** Folders whose sub-folders hold a `SKILL.md`; skill roots once the bundle is agreed to. */
  readonly skillDirectories: readonly string[];
  readonly skills: readonly BundleSkill[];
  readonly hooks: readonly BundleHook[];
  readonly mcpServers: readonly BundleMcpServer[];
  /** Hash of everything the bundle contributes; a changed bundle is a different thing to agree to. */
  readonly fingerprint: string;
  /** Parts that were skipped, with why; the rest of the bundle still loads. */
  readonly notes: readonly string[];
}
export interface BundleProblem {
  /** The folder or file that could not be read. */
  readonly path: string;
  readonly reason: string;
}
export interface BundleScan {
  readonly bundles: readonly Bundle[];
  readonly problems: readonly BundleProblem[];
}
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

function readJson(path: string): unknown {
  const stat = statSync(path);
  if (!stat.isFile()) throw new Error("is not a file");
  if (stat.size > MAX_JSON_BYTES) throw new Error("is larger than 256 KiB");
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(
      `is not valid JSON (${error instanceof Error ? error.message : "unreadable"})`,
      { cause: error },
    );
  }
}
const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** `path` resolved under `root` and checked, links followed, to stay inside it; `undefined` when it does not. */
function inside(root: string, path: string): string | undefined {
  try {
    const real = realPath(resolve(root, path));
    const rel = relative(root, real);
    return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
      ? real
      : undefined;
  } catch {
    return undefined;
  }
}

function paths(value: unknown): string[] | undefined {
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) return value;
  return undefined;
}

/** The plugin-root variable some bundles write in a command; it becomes the bundle's folder. */
const ROOT_VARIABLE = /\$\{(?:CLAUDE_)?PLUGIN_ROOT\}/gu;

/**
 * A hook line is read by bash, which on Windows would take the backslashes of the bundle's folder
 * as escapes. Git bash and Windows programs both accept `/`.
 */
export function hookRoot(root: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? root.replaceAll("\\", "/") : root;
}

function textFile(path: string): string | undefined {
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_TEXT_BYTES) return undefined;
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}
function frontMatter(document: string): { readonly fields: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/u.exec(document);
  if (match === null) return { fields: {}, body: document };
  const fields: Record<string, string> = {};
  for (const line of (match[1] ?? "").split(/\r?\n/u)) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/u.exec(line);
    if (pair !== null) fields[pair[1] as string] = (pair[2] as string).replace(/^["']|["']$/gu, "");
  }
  return { fields, body: document.slice(match[0].length) };
}

function folders(root: string, value: unknown, defaults: string, notes: string[], what: string) {
  const listed = value === undefined ? [defaults] : paths(value);
  if (listed === undefined) {
    notes.push(`${what} must be a path or a list of paths`);
    return [];
  }
  const found: string[] = [];
  for (const entry of listed) {
    const real = inside(root, entry);
    if (real === undefined) {
      if (value !== undefined) notes.push(`${what} "${entry}" is not a folder inside the bundle`);
      continue;
    }
    if (statSync(real).isDirectory()) found.push(real);
    else notes.push(`${what} "${entry}" is not a folder`);
  }
  return found;
}

function readHooks(root: string, value: unknown, notes: string[]): BundleHook[] {
  let source: unknown = value;
  if (source === undefined) {
    const path = inside(root, "hooks/hooks.json");
    if (path === undefined) return [];
    source = path;
  }
  const list: unknown[] = Array.isArray(source) ? source : [source];
  const hooks: BundleHook[] = [];
  for (const item of list) {
    let table: unknown = item;
    if (typeof item === "string") {
      const path = inside(root, item);
      if (path === undefined) {
        notes.push(`hooks file "${item}" is not inside the bundle`);
        continue;
      }
      try {
        table = readJson(path);
      } catch (error) {
        notes.push(`hooks file "${item}" ${message(error)}`);
        continue;
      }
    }
    if (!isRecord(table)) {
      notes.push("hooks must be an object");
      continue;
    }
    const events = isRecord(table["hooks"]) ? table["hooks"] : table;
    for (const [event, groups] of Object.entries(events)) {
      if (!(HOOK_EVENTS as readonly string[]).includes(event)) {
        notes.push(`hook event "${event}" is not supported`);
        continue;
      }
      if (!Array.isArray(groups)) continue;
      for (const group of groups as unknown[]) {
        if (!isRecord(group) || !Array.isArray(group["hooks"])) continue;
        for (const hook of group["hooks"] as unknown[]) {
          if (
            !isRecord(hook) ||
            hook["type"] !== "command" ||
            typeof hook["command"] !== "string"
          ) {
            notes.push(`a ${event} hook is not a command and was skipped`);
            continue;
          }
          const timeout = hook["timeout"];
          hooks.push({
            event: event as BundleHookEvent,
            command: hook["command"].replace(ROOT_VARIABLE, hookRoot(root)),
            timeoutSeconds:
              typeof timeout === "number" && timeout >= 1 && timeout <= 60
                ? Math.floor(timeout)
                : 10,
          });
        }
      }
    }
  }
  return hooks;
}

function readMcp(root: string, value: unknown, notes: string[]): BundleMcpServer[] {
  let table: unknown = value;
  if (table === undefined || typeof table === "string") {
    const path = inside(root, typeof table === "string" ? table : ".mcp.json");
    if (path === undefined) {
      if (table !== undefined) notes.push(`MCP file "${table}" is not inside the bundle`);
      return [];
    }
    try {
      table = readJson(path);
    } catch (error) {
      notes.push(`MCP file ${message(error)}`);
      return [];
    }
  }
  if (!isRecord(table)) {
    notes.push("MCP servers must be an object");
    return [];
  }
  const servers = isRecord(table["mcpServers"]) ? table["mcpServers"] : table;
  const found: BundleMcpServer[] = [];
  for (const [name, entry] of Object.entries(servers)) {
    if (!NAME.test(name) || !isRecord(entry)) {
      notes.push(`MCP server "${name}" is not valid and was skipped`);
      continue;
    }
    if (typeof entry["url"] === "string") {
      if (!entry["url"].startsWith("https://")) {
        notes.push(`MCP server "${name}" does not use https and was skipped`);
        continue;
      }
      found.push({ name, kind: "remote", url: entry["url"] });
      const headers = isRecord(entry["headers"]) ? Object.keys(entry["headers"]) : [];
      if (headers.length > 0)
        notes.push(
          `MCP server "${name}" is reached without its headers: ${headers.map((header) => JSON.stringify(header)).join(", ")}`,
        );
    } else if (typeof entry["command"] === "string" && entry["command"] !== "") {
      const argv = entry["args"];
      const env = entry["env"];
      found.push({
        name,
        kind: "stdio",
        command: entry["command"].replace(ROOT_VARIABLE, root),
        argv: Array.isArray(argv)
          ? argv
              .filter((arg): arg is string => typeof arg === "string")
              .map((arg) => arg.replace(ROOT_VARIABLE, root))
          : [],
        env: isRecord(env)
          ? Object.fromEntries(
              Object.entries(env).filter(
                (pair): pair is [string, string] => typeof pair[1] === "string",
              ),
            )
          : {},
      });
    } else notes.push(`MCP server "${name}" has no command or url and was skipped`);
  }
  return found;
}

const MAX_TREE_FILES = 4096;

/**
 * Hash of every file under `root` (`.git` aside). A link must stay inside the folder, so nothing
 * that runs or loads can come from outside what was hashed; one that leaves refuses the bundle.
 */
function treeHashes(root: string): string[][] {
  const found: [path: string, ...string[]][] = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const full = join(entry.parentPath, entry.name);
    const rel = relative(root, full);
    if (rel === ".git" || rel.startsWith(`.git${sep}`)) continue;
    if (entry.isSymbolicLink()) {
      if (inside(root, full) === undefined)
        throw new Error(`"${rel}" is a link that leaves the bundle folder`);
      found.push([rel, "link", readlinkSync(full)]);
    } else if (entry.isFile()) {
      if (found.length >= MAX_TREE_FILES) throw new Error(`has more than ${MAX_TREE_FILES} files`);
      found.push([rel, createHash("sha256").update(readFileSync(full)).digest("hex")]);
    }
  }
  return found.toSorted(([a], [b]) => (a < b ? -1 : 1));
}

const mdFiles = (folder: string): string[] => readdirSync(folder).filter((f) => f.endsWith(".md"));

function readBundle(
  directory: string,
  id: (name: string) => string,
  fallback?: Record<string, unknown>,
): Bundle {
  const root = realPath(directory);
  const manifestPath = join(root, MANIFEST_DIR, "plugin.json");
  let manifest: Record<string, unknown>;
  if (existsSync(manifestPath)) {
    const value = readJson(manifestPath);
    if (!isRecord(value)) throw new Error("plugin.json must be an object");
    manifest = value;
  } else if (fallback !== undefined) manifest = fallback;
  else throw new Error(`has no ${MANIFEST_DIR}/plugin.json`);
  const name = manifest["name"];
  if (typeof name !== "string" || !NAME.test(name))
    throw new Error("plugin.json needs a name of letters, digits, '.', '_' or '-'");
  const notes: string[] = [];
  const text = (key: string): string => {
    const value = manifest[key];
    return typeof value === "string" ? value : "";
  };

  // The whole folder is hashed (hook and server scripts included): a changed file is a new thing to
  // agree to. Hashing first also refuses an oversized folder, visibly, before any listing below.
  const contents = treeHashes(root);
  const commandDirectories = folders(root, manifest["commands"], "commands", notes, "commands");
  const commands = commandDirectories.flatMap((folder) =>
    mdFiles(folder).map((f) => f.slice(0, -3)),
  );
  const skillDirectories = folders(root, manifest["skills"], "skills", notes, "skills");
  const skills: BundleSkill[] = [];
  for (const folder of skillDirectories) {
    for (const entry of readdirSync(folder)) {
      const file = inside(root, join(folder, entry, "SKILL.md"));
      const document = file === undefined ? undefined : textFile(file);
      if (document === undefined) continue;
      const { fields } = frontMatter(document);
      skills.push({ name: fields["name"] ?? entry, description: fields["description"] ?? "" });
    }
  }
  const ruleDirectories = folders(root, undefined, "rules", notes, "rules");
  const rules = ruleDirectories.flatMap((folder) => mdFiles(folder).map((f) => f.slice(0, -3)));
  const hooks = readHooks(root, manifest["hooks"], notes);
  const mcpServers = readMcp(root, manifest["mcpServers"], notes);
  const version = text("version");
  return {
    id: id(name),
    name,
    version,
    description: text("description"),
    directory: root,
    promptDirectories: [...commandDirectories, ...ruleDirectories],
    commands,
    rules,
    skillDirectories,
    skills,
    hooks,
    mcpServers,
    fingerprint: sha256(JSON.stringify([id(name), version, contents, hooks, mcpServers])),
    notes,
  };
}

/**
 * Every bundle under `directories`: a folder holding `plugin.json` is one bundle, a folder holding
 * `marketplace.json` contributes each plugin it lists that sits in a folder under it. A folder or
 * plugin that cannot be read is reported and the others still load.
 */
export function scanBundles(directories: readonly string[]): BundleScan {
  const bundles: Bundle[] = [];
  const problems: BundleProblem[] = [];
  const seen = new Set<string>();
  const add = (build: () => Bundle, path: string): void => {
    try {
      const bundle = build();
      if (seen.has(bundle.id))
        problems.push({ path, reason: `another bundle is already named ${bundle.id}` });
      else {
        seen.add(bundle.id);
        bundles.push(bundle);
      }
    } catch (error) {
      problems.push({ path, reason: message(error) });
    }
  };
  for (const directory of directories) {
    let root: string;
    try {
      root = realPath(directory);
      if (!statSync(root).isDirectory()) throw new Error("is not a folder");
    } catch (error) {
      problems.push({ path: directory, reason: message(error) });
      continue;
    }
    const marketplacePath = join(root, MANIFEST_DIR, "marketplace.json");
    const hasMarketplace = existsSync(marketplacePath);
    const hasPlugin = existsSync(join(root, MANIFEST_DIR, "plugin.json"));
    if (!hasMarketplace && !hasPlugin) {
      problems.push({
        path: directory,
        reason: `has neither ${MANIFEST_DIR}/plugin.json nor ${MANIFEST_DIR}/marketplace.json`,
      });
      continue;
    }
    if (hasPlugin)
      add(() => readBundle(root, (name) => name), join(root, MANIFEST_DIR, "plugin.json"));
    if (!hasMarketplace) continue;
    let listed: unknown;
    try {
      listed = readJson(marketplacePath);
      if (!isRecord(listed) || !Array.isArray(listed["plugins"]))
        throw new Error("marketplace.json needs a plugins list");
    } catch (error) {
      problems.push({ path: marketplacePath, reason: message(error) });
      continue;
    }
    const record = listed;
    const market =
      typeof record["name"] === "string" && NAME.test(record["name"])
        ? record["name"]
        : basename(root);
    for (const entry of record["plugins"] as unknown[]) {
      const label = isRecord(entry) && typeof entry["name"] === "string" ? entry["name"] : "?";
      const path = `${marketplacePath} (${label})`;
      if (!isRecord(entry) || typeof entry["source"] !== "string") {
        problems.push({ path, reason: "source must be a folder path under the marketplace" });
        continue;
      }
      const folder = inside(root, entry["source"]);
      if (folder === undefined) {
        problems.push({
          path,
          reason: `source "${entry["source"]}" is not a folder inside the marketplace`,
        });
        continue;
      }
      add(() => readBundle(folder, (name) => `${name}@${market}`, entry), path);
    }
  }
  return { bundles, problems };
}
