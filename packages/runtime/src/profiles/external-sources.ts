import { constants } from "node:fs";
import { access, lstat, readdir, realpath, stat } from "node:fs/promises";
import { basename, delimiter, extname, isAbsolute, join, resolve } from "node:path";
import { runsWindows } from "../commands/command-platform.ts";
import { onPath } from "../mcp/project-file.ts";
import type { McpServerSetting } from "../mcp/settings.ts";
import { redactStructured } from "../redaction/structured.ts";
import { parseSkillInstructions } from "../skills/discovery.ts";
import {
  parseSettings,
  readSource,
  translateSettings,
  type ExternalImportPreview,
  type ImportedSkill,
} from "./external-import.ts";
import { parsePortableCoreProfile, unsafeInstructions } from "./import-export.ts";

type ExternalKind = "mcp" | "instructions" | "skill";

export interface ExternalItem {
  /** Stable across scans of the same files. */
  readonly id: string;
  readonly product: string;
  readonly kind: ExternalKind;
  /** The server id, file name or skill name. */
  readonly label: string;
  /** Where it was read: `~/` for the home, relative for the project. */
  readonly path: string;
  /** What the copy holds: the text of an instruction or skill, a summary of an MCP server. */
  readonly preview: string;
  readonly instructions?: string;
  readonly skill?: ImportedSkill;
  readonly server?: McpServerSetting;
  readonly mapped: readonly string[];
  readonly unsupported: readonly string[];
  readonly secretReferences: readonly string[];
  /** Why it cannot be imported; the item is still listed. */
  readonly blocked?: string;
}

export interface ExternalSource {
  readonly product: string;
  readonly items: readonly ExternalItem[];
}

type Scope = "home" | "project";
type Dialect = "plain" | "opencode" | "gemini";

interface McpFile {
  readonly product: string;
  readonly scope: Scope;
  readonly path: string;
  /** Where the server table sits inside the document. */
  readonly key: readonly string[];
  readonly dialect?: Dialect;
}
interface TextFile {
  readonly product: string;
  readonly scope: Scope;
  readonly path: string;
  readonly kind: "instructions" | "skill";
  /** A folder: every file with one of these endings (instructions) or every skill folder. */
  readonly folder?: readonly string[];
}

const MAC_CODE = "Library/Application Support/Code/User";
const MAC_CLAUDE = "Library/Application Support/Claude";
const MCP_FILES: readonly McpFile[] = [
  { product: "VS Code", scope: "project", path: ".vscode/mcp.json", key: ["servers"] },
  { product: "VS Code", scope: "project", path: ".vscode/settings.json", key: ["mcp", "servers"] },
  { product: "VS Code", scope: "home", path: `${MAC_CODE}/mcp.json`, key: ["servers"] },
  { product: "VS Code", scope: "home", path: `${MAC_CODE}/settings.json`, key: ["mcp", "servers"] },
  { product: "VS Code", scope: "home", path: ".config/Code/User/mcp.json", key: ["servers"] },
  {
    product: "VS Code",
    scope: "home",
    path: ".config/Code/User/settings.json",
    key: ["mcp", "servers"],
  },
  { product: "Cursor", scope: "project", path: ".cursor/mcp.json", key: ["mcpServers"] },
  { product: "Cursor", scope: "home", path: ".cursor/mcp.json", key: ["mcpServers"] },
  {
    product: "Windsurf",
    scope: "home",
    path: ".codeium/windsurf/mcp_config.json",
    key: ["mcpServers"],
  },
  { product: "Claude Code", scope: "project", path: ".mcp.json", key: ["mcpServers"] },
  { product: "Claude Code", scope: "home", path: ".claude.json", key: ["mcpServers"] },
  {
    product: "Claude Desktop",
    scope: "home",
    path: `${MAC_CLAUDE}/claude_desktop_config.json`,
    key: ["mcpServers"],
  },
  {
    product: "Claude Desktop",
    scope: "home",
    path: ".config/Claude/claude_desktop_config.json",
    key: ["mcpServers"],
  },
  {
    product: "Gemini CLI",
    scope: "home",
    path: ".gemini/settings.json",
    key: ["mcpServers"],
    dialect: "gemini",
  },
  {
    product: "Gemini CLI",
    scope: "project",
    path: ".gemini/settings.json",
    key: ["mcpServers"],
    dialect: "gemini",
  },
  {
    product: "OpenCode",
    scope: "home",
    path: ".config/opencode/opencode.json",
    key: ["mcp"],
    dialect: "opencode",
  },
  {
    product: "OpenCode",
    scope: "project",
    path: "opencode.json",
    key: ["mcp"],
    dialect: "opencode",
  },
  {
    product: "OpenCode",
    scope: "project",
    path: "opencode.jsonc",
    key: ["mcp"],
    dialect: "opencode",
  },
  { product: "Codex CLI", scope: "home", path: ".codex/config.toml", key: ["mcp_servers"] },
  { product: "Codex CLI", scope: "project", path: ".codex/config.toml", key: ["mcp_servers"] },
];

const MD = [".md", ".mdc"];
const TEXT_FILES: readonly TextFile[] = [
  { product: "Cursor", scope: "project", path: ".cursorrules", kind: "instructions" },
  { product: "Cursor", scope: "project", path: ".cursor/rules", kind: "instructions", folder: MD },
  { product: "Windsurf", scope: "project", path: ".windsurfrules", kind: "instructions" },
  {
    product: "Windsurf",
    scope: "project",
    path: ".windsurf/rules",
    kind: "instructions",
    folder: MD,
  },
  {
    product: "Windsurf",
    scope: "home",
    path: ".codeium/windsurf/memories/global_rules.md",
    kind: "instructions",
  },
  { product: "Claude Code", scope: "home", path: ".claude/CLAUDE.md", kind: "instructions" },
  { product: "Claude Code", scope: "project", path: "CLAUDE.md", kind: "instructions" },
  { product: "Claude Code", scope: "home", path: ".claude/skills", kind: "skill", folder: [] },
  { product: "Claude Code", scope: "project", path: ".claude/skills", kind: "skill", folder: [] },
  { product: "Gemini CLI", scope: "home", path: ".gemini/GEMINI.md", kind: "instructions" },
  { product: "Gemini CLI", scope: "project", path: "GEMINI.md", kind: "instructions" },
  { product: "OpenCode", scope: "home", path: ".config/opencode/AGENTS.md", kind: "instructions" },
  { product: "OpenCode", scope: "home", path: ".config/opencode/skill", kind: "skill", folder: [] },
  { product: "OpenCode", scope: "project", path: ".opencode/skill", kind: "skill", folder: [] },
  { product: "Codex CLI", scope: "home", path: ".codex/AGENTS.md", kind: "instructions" },
  // Both tools read this one file; it is listed once.
  { product: "Codex CLI, OpenCode", scope: "project", path: "AGENTS.md", kind: "instructions" },
  {
    product: "GitHub Copilot",
    scope: "project",
    path: ".github/copilot-instructions.md",
    kind: "instructions",
  },
  {
    product: "GitHub Copilot",
    scope: "project",
    path: ".github/instructions",
    kind: "instructions",
    folder: [".instructions.md"],
  },
];

const FOLDER_LIMIT = 64;
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : "the file could not be read";

/**
 * The scanned folders; `shown` is how the home folder is written in item paths (`~` by default). One
 * folder scanned as both writes every path from it, so a file both scopes find is listed once.
 */
type Roots = Readonly<Record<Scope, string>> & { readonly shown?: string };

const describe = (roots: Roots, scope: Scope, path: string): string =>
  scope === "home" || roots.home === roots.project ? `${roots.shown ?? "~"}/${path}` : path;

const exists = async (path: string): Promise<boolean> => {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    // A linked or unreadable path is listed (and refused on read), not hidden.
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
};

function blockedItem(
  base: Pick<ExternalItem, "id" | "product" | "kind" | "label" | "path">,
  reason: string,
): ExternalItem {
  return {
    ...base,
    preview: "",
    mapped: [],
    unsupported: [],
    secretReferences: [],
    blocked: reason,
  };
}

/** One tool's server entry in the shared `command`/`args`/`url`/`env`/`headers` shape. */
function normalize(raw: unknown, dialect: Dialect): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const { type: _type, ...config } = raw as Record<string, unknown>;
  if (dialect === "opencode") {
    const { command, environment, enabled: _enabled, ...rest } = config;
    const [exe, ...args] = Array.isArray(command) ? command : [command];
    return {
      ...rest,
      command: exe,
      ...(Array.isArray(command) ? { args } : {}),
      ...(environment === undefined ? {} : { env: environment }),
    };
  }
  if (dialect === "gemini") {
    const { httpUrl, ...rest } = config;
    return httpUrl === undefined ? rest : { ...rest, url: httpUrl };
  }
  return config;
}

function serverSummary(server: McpServerSetting, resolved?: string): string {
  const transport = server.transport;
  if (transport.kind !== "stdio") return `url: ${transport.url}`;
  return `command: ${[resolved ?? transport.command, ...transport.argv].join(" ")}`;
}

/**
 * A bare command name (`npx`, `uvx`) as the launching client's PATH sees it: the first executable
 * regular file in an absolute PATH folder. Returns that hit and its canonical path, which is what
 * the runtime requires (and what is stored).
 */
async function findOnPath(
  command: string,
  path: string,
): Promise<{ found: string; canonical: string } | undefined> {
  if (runsWindows()) {
    const program = onPath(command, path);
    return program === undefined ? undefined : { found: program, canonical: program };
  }
  for (const folder of path.split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const found = join(folder, command);
    try {
      await access(found, constants.X_OK);
      if ((await stat(found)).isFile()) return { found, canonical: await realpath(found) };
    } catch {
      // not here; try the next folder
    }
  }
  return undefined;
}

async function serverItem(
  file: McpFile,
  id: string,
  raw: unknown,
  path: string,
  base: Pick<ExternalItem, "id" | "product" | "kind" | "label" | "path">,
): Promise<ExternalItem> {
  const mapped: string[] = [];
  const unsupported: string[] = [];
  const secretReferences: string[] = [];
  const servers: McpServerSetting[] = [];
  let config = normalize(raw, file.dialect ?? "plain");
  let resolved: string | undefined;
  const command = (config as { command?: unknown } | null)?.command;
  if (typeof command === "string" && command !== "" && !/[\\/]/u.test(command)) {
    const hit = await findOnPath(command, path);
    if (hit === undefined)
      return blockedItem(base, `${command}: not found on PATH; use an absolute command path`);
    config = { ...(config as object), command: hit.canonical };
    resolved = `${command} -> ${hit.found}${hit.canonical === hit.found ? "" : ` (${hit.canonical})`}`;
  }
  try {
    translateSettings(
      { mcpServers: { [id]: config } },
      mapped,
      unsupported,
      secretReferences,
      servers,
    );
  } catch (error) {
    return blockedItem(base, messageOf(error));
  }
  const server = servers[0];
  if (server === undefined)
    return blockedItem(base, unsupported[0] ?? secretReferences[0] ?? "not a usable MCP server");
  if (resolved !== undefined) mapped.push(`${id}: command ${resolved} (found on PATH)`);
  return {
    ...base,
    preview: serverSummary(server, resolved),
    server,
    mapped,
    unsupported,
    secretReferences,
  };
}

async function mcpItems(roots: Roots, file: McpFile, path: string): Promise<ExternalItem[]> {
  const full = join(roots[file.scope], file.path);
  if (!(await exists(full))) return [];
  const shown = describe(roots, file.scope, file.path);
  const base = { product: file.product, kind: "mcp" as const, path: shown };
  try {
    const extension = extname(file.path) === ".toml" ? ".toml" : ".jsonc";
    const text = await readSource(full, {
      root: resolve(roots[file.scope]),
      relativePath: file.path,
    });
    let table: unknown = parseSettings(text, extension);
    for (const part of file.key)
      table =
        table && typeof table === "object" ? (table as Record<string, unknown>)[part] : undefined;
    if (table === undefined) return [];
    if (!table || typeof table !== "object" || Array.isArray(table))
      return [
        blockedItem(
          { ...base, id: `${file.product}|${shown}`, label: basename(file.path) },
          `${file.key.join(".")}: use an object of servers.`,
        ),
      ];
    return await Promise.all(
      Object.entries(table).map(([id, raw]) =>
        serverItem(file, id, raw, path, {
          ...base,
          id: `${file.product}|${shown}|${id}`,
          label: id,
        }),
      ),
    );
  } catch (error) {
    return [
      blockedItem(
        { ...base, id: `${file.product}|${shown}`, label: basename(file.path) },
        messageOf(error),
      ),
    ];
  }
}

async function textItem(
  roots: Roots,
  file: TextFile,
  relativePath: string,
  label: string,
): Promise<ExternalItem> {
  const shown = describe(roots, file.scope, relativePath);
  const base = {
    id: `${file.product}|${shown}`,
    product: file.product,
    kind: file.kind,
    label,
    path: shown,
  };
  try {
    const source = await readSource(join(roots[file.scope], relativePath), {
      root: resolve(roots[file.scope]),
      relativePath,
    });
    const body = file.kind === "skill" ? parseSkillInstructions(source, label) : source;
    if (body === undefined)
      return blockedItem(
        base,
        "add valid YAML name (matching the folder) and description frontmatter.",
      );
    if (redactStructured(source).changed)
      return blockedItem(base, "secret-like content omitted; configure credentials separately");
    // Same limits the profile enforces: size, NUL and private paths.
    const unsafe = unsafeInstructions(body);
    if (unsafe !== undefined) return blockedItem(base, unsafe);
    return {
      ...base,
      preview: body,
      ...(file.kind === "skill"
        ? {
            skill: { name: label, source, from: describe(roots, file.scope, file.path) },
            mapped: [`${shown} → skill $${label}`],
          }
        : { instructions: body, mapped: [`${shown} → instructions.text (independent text copy)`] }),
      unsupported:
        file.kind === "skill"
          ? [`${shown}: scripts, assets and tool permissions are not imported`]
          : [],
      secretReferences: [],
    };
  } catch (error) {
    return blockedItem(base, messageOf(error));
  }
}

async function textItems(roots: Roots, file: TextFile): Promise<ExternalItem[]> {
  const full = join(roots[file.scope], file.path);
  if (!(await exists(full))) return [];
  if (file.folder === undefined)
    return [await textItem(roots, file, file.path, basename(file.path))];
  let names: string[];
  try {
    names = (await readdir(full, { withFileTypes: true }))
      .filter((entry) => (file.kind === "skill" ? entry.isDirectory() : !entry.isDirectory()))
      .map((entry) => entry.name)
      .filter(
        (name) => file.kind === "skill" || (file.folder ?? []).some((end) => name.endsWith(end)),
      )
      .toSorted((a, b) => a.localeCompare(b))
      .slice(0, FOLDER_LIMIT);
  } catch {
    return [];
  }
  return Promise.all(
    names.map((name) =>
      file.kind === "skill"
        ? textItem(roots, file, `${file.path}/${name}/SKILL.md`, name)
        : textItem(roots, file, `${file.path}/${name}`, name),
    ),
  );
}

/**
 * Reads other tools' configuration as inert data from fixed paths under the two roots; never walks
 * ancestors. Nothing runs, writes or enables anything: servers arrive disabled and credentials are
 * named, never carried. `path` is the launching client's PATH (default: this process's), used to
 * resolve bare MCP commands.
 */
export async function scanExternalSources(
  roots: Roots & { readonly path?: string },
): Promise<readonly ExternalSource[]> {
  const found = new Map<string, ExternalItem[]>();
  const seen = new Set<string>();
  const add = (items: ExternalItem[]): void => {
    for (const item of items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      found.set(item.product, [...(found.get(item.product) ?? []), item]);
    }
  };
  const path = roots.path ?? process.env["PATH"] ?? "";
  for (const file of MCP_FILES) add(await mcpItems(roots, file, path));
  for (const file of TEXT_FILES) add(await textItems(roots, file));
  return [...found].map(([product, items]) => ({ product, items }));
}

/** The one preview the chosen items make together; refuses blocked items and server ids that clash. */
export function combineExternalItems(items: readonly ExternalItem[]): ExternalImportPreview {
  const servers: McpServerSetting[] = [];
  for (const item of items) {
    if (item.blocked !== undefined)
      throw new TypeError(`${item.product} ${item.path}: ${item.blocked}`);
    if (item.server === undefined) continue;
    if (servers.some((server) => server.id === item.server?.id))
      throw new TypeError(`${item.server.id}: two chosen servers share this id; leave one out.`);
    servers.push(item.server);
  }
  const document = parsePortableCoreProfile({
    format: "sypi-core-profile",
    version: 1,
    appearance: { theme: "dark" },
    instructions: {
      text: items
        .map((item) => item.instructions)
        .filter((text) => text !== undefined)
        .join("\n\n"),
    },
    skills: {},
  });
  const skills = items.flatMap((item) => (item.skill === undefined ? [] : [item.skill]));
  const clash = skills.find(
    (skill, at) => skills.findIndex((other) => other.name === skill.name) !== at,
  );
  if (clash !== undefined)
    throw new TypeError(`${clash.name}: two chosen skills share this name; leave one out.`);
  return {
    document,
    servers,
    skills,
    mapped: items.flatMap((item) => item.mapped),
    unsupported: items.flatMap((item) => item.unsupported),
    secretReferences: items.flatMap((item) => item.secretReferences),
  };
}
