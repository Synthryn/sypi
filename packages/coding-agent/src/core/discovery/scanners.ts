/**
 * Shared directory scanners used by the per-harness finders. Each scanner is
 * additive: it returns what it found and records DiscoveryIssues for anything
 * it had to skip. Symlinks are only followed for extension dirs; dotfiles are
 * skipped everywhere.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "../../utils/frontmatter.ts";
import { isRecord, type FinderContext } from "./context.ts";
import {
  errorMessage,
  isExecutable,
  listDirEntries,
  readTextFileSafe,
  tryStat,
} from "./fs-utils.ts";
import { normalizeMcpEntry } from "./mcp-common.ts";
import type {
  CapabilityOrigin,
  CommandCapability,
  CommandFormat,
  ExtensionCapability,
  HookCapability,
  McpCapability,
  SkillCapability,
  ToolCapability,
} from "./types.ts";

export function scanSkillsDir(
  dir: string | undefined,
  origin: CapabilityOrigin,
  ctx: FinderContext,
): SkillCapability[] {
  if (dir === undefined) return [];
  const entries = listDirEntries(dir, origin.source, origin.scope, ctx.issues) ?? [];
  const result: SkillCapability[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (!entry.isDirectory()) continue;
    const skillFile = join(dir, entry.name, "SKILL.md");
    const text = readTextFileSafe(skillFile, origin.source, origin.scope, ctx.issues);
    if (text === undefined) continue;
    const { frontmatter } = parseFrontmatter(text);
    const fmName = frontmatter["name"];
    const name = typeof fmName === "string" && fmName.trim() !== "" ? fmName.trim() : entry.name;
    const description =
      typeof frontmatter["description"] === "string" ? frontmatter["description"] : undefined;
    result.push({
      kind: "skill",
      name,
      source: origin.source,
      scope: origin.scope,
      priority: origin.priority,
      path: skillFile,
      ...(description === undefined ? {} : { description }),
      frontmatter,
    });
  }
  return result;
}

export function scanCommandsDir(
  dir: string | undefined,
  origin: CapabilityOrigin,
  ctx: FinderContext,
  options: { nested?: boolean; prefix?: string; format?: CommandFormat } = {},
): CommandCapability[] {
  if (dir === undefined) return [];
  const entries = listDirEntries(dir, origin.source, origin.scope, ctx.issues) ?? [];
  const result: CommandCapability[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      // claude nested commands become dir:cmd aliases.
      if (options.nested) {
        const prefix =
          options.prefix === undefined ? entry.name : `${options.prefix}:${entry.name}`;
        result.push(...scanCommandsDir(full, origin, ctx, { ...options, prefix }));
      }
      continue;
    }
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith(".md")) continue;
    const text = readTextFileSafe(full, origin.source, origin.scope, ctx.issues);
    if (text === undefined) continue;
    const { frontmatter } = parseFrontmatter(text);
    const fmName = frontmatter["name"];
    const base = entry.name.slice(0, -3);
    const name =
      typeof fmName === "string" && fmName.trim() !== ""
        ? fmName.trim()
        : options.prefix === undefined
          ? base
          : `${options.prefix}:${base}`;
    result.push({
      kind: "command",
      name,
      source: origin.source,
      scope: origin.scope,
      priority: origin.priority,
      path: full,
      format: options.format ?? "markdown",
    });
  }
  return result;
}

const TOOL_FORMATS: Readonly<Record<string, ToolCapability["format"]>> = {
  ts: "ts",
  js: "js",
  sh: "exec",
  bash: "exec",
  py: "exec",
};

export function scanToolsDir(
  dir: string | undefined,
  origin: CapabilityOrigin,
  ctx: FinderContext,
): ToolCapability[] {
  if (dir === undefined) return [];
  const entries = listDirEntries(dir, origin.source, origin.scope, ctx.issues) ?? [];
  const result: ToolCapability[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (!entry.isFile()) continue;
    const dot = entry.name.lastIndexOf(".");
    if (dot === -1) continue;
    const format = TOOL_FORMATS[entry.name.slice(dot + 1)];
    if (format === undefined) continue;
    result.push({
      kind: "tool",
      name: entry.name.slice(0, dot),
      source: origin.source,
      scope: origin.scope,
      priority: origin.priority,
      path: join(dir, entry.name),
      format,
    });
  }
  return result;
}

const HOOK_SHELLS: Readonly<Record<string, string>> = {
  sh: "sh",
  bash: "bash",
  zsh: "zsh",
  fish: "fish",
};

export function scanHooksDir(
  dir: string | undefined,
  event: HookCapability["event"],
  origin: CapabilityOrigin,
  ctx: FinderContext,
): HookCapability[] {
  if (dir === undefined) return [];
  const entries = listDirEntries(dir, origin.source, origin.scope, ctx.issues) ?? [];
  const result: HookCapability[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (!entry.isFile()) continue;
    const dot = entry.name.lastIndexOf(".");
    if (dot === -1) continue;
    const shell = HOOK_SHELLS[entry.name.slice(dot + 1)];
    if (shell === undefined) continue;
    const full = join(dir, entry.name);
    if (!isExecutable(full)) {
      ctx.issues.push({
        source: origin.source,
        scope: origin.scope,
        path: full,
        code: "skipped-file",
        message: `hook ${entry.name} is not executable`,
      });
      continue;
    }
    result.push({
      kind: "hook",
      event,
      name: entry.name.slice(0, dot),
      source: origin.source,
      scope: origin.scope,
      priority: origin.priority,
      path: full,
      shell,
    });
  }
  return result;
}

/**
 * Scans an extensions/plugins dir. Direct .ts/.js files qualify, as do dirs
 * holding index.ts/index.js or a package.json. `manifestKey` (claude's
 * "extensions") requires the marker key inside package.json for a
 * package-only dir to qualify. Symlinks are followed here only.
 */
export function scanExtensionDir(
  dir: string | undefined,
  origin: CapabilityOrigin,
  ctx: FinderContext,
  options: { manifestKey?: string } = {},
): ExtensionCapability[] {
  if (dir === undefined) return [];
  const entries = listDirEntries(dir, origin.source, origin.scope, ctx.issues) ?? [];
  const result: ExtensionCapability[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    const stats = tryStat(full);
    if (stats === undefined) continue;
    if (stats.isFile()) {
      if (entry.name.endsWith(".ts") || entry.name.endsWith(".js")) {
        result.push({
          kind: "extension",
          name: entry.name.replace(/\.(ts|js)$/, ""),
          source: origin.source,
          scope: origin.scope,
          priority: origin.priority,
          path: full,
        });
      }
      continue;
    }
    if (!stats.isDirectory()) continue;
    const manifestPath = join(full, "package.json");
    const pkgText = readTextFileSafe(manifestPath, origin.source, origin.scope, ctx.issues);
    let manifest: Record<string, unknown> | undefined;
    if (pkgText !== undefined) {
      try {
        const parsed: unknown = JSON.parse(pkgText);
        if (isRecord(parsed)) manifest = parsed;
      } catch (error) {
        ctx.issues.push({
          source: origin.source,
          scope: origin.scope,
          path: manifestPath,
          code: "malformed-config",
          message: `invalid package.json: ${errorMessage(error)}`,
        });
      }
    }
    const hasIndex = existsSync(join(full, "index.ts")) || existsSync(join(full, "index.js"));
    const manifestOk =
      options.manifestKey === undefined ||
      (manifest !== undefined && manifest[options.manifestKey] !== undefined);
    if (hasIndex || manifestOk) {
      result.push({
        kind: "extension",
        name: entry.name,
        source: origin.source,
        scope: origin.scope,
        priority: origin.priority,
        path: full,
        ...(manifest === undefined ? {} : { manifest }),
      });
    }
  }
  return result;
}

/**
 * Scans a config file holding a plain JSON "mcpServers" (or custom key) map.
 * A missing file or missing key is normal; malformed JSON or a wrong-typed
 * key is a malformed-config issue. `parse` lets callers plug in the JSONC
 * parser for opencode config files.
 */
export function scanMcpServersFile(
  file: string | undefined,
  origin: CapabilityOrigin,
  ctx: FinderContext,
  options: { serversKey?: string; parse?: (text: string) => unknown } = {},
): McpCapability[] {
  if (file === undefined) return [];
  const text = readTextFileSafe(file, origin.source, origin.scope, ctx.issues);
  if (text === undefined) return [];
  let parsed: unknown;
  try {
    parsed = (options.parse ?? JSON.parse)(text);
  } catch (error) {
    ctx.issues.push({
      source: origin.source,
      scope: origin.scope,
      path: file,
      code: "malformed-config",
      message: `could not parse ${file}: ${errorMessage(error)}`,
    });
    return [];
  }
  if (!isRecord(parsed)) {
    ctx.issues.push({
      source: origin.source,
      scope: origin.scope,
      path: file,
      code: "malformed-config",
      message: `${file} must be a JSON object`,
    });
    return [];
  }
  const serversKey = options.serversKey ?? "mcpServers";
  const servers = parsed[serversKey];
  if (servers !== undefined && !isRecord(servers)) {
    ctx.issues.push({
      source: origin.source,
      scope: origin.scope,
      path: file,
      code: "malformed-config",
      message: `"${serversKey}" in ${file} must be a map`,
    });
    return [];
  }
  if (servers === undefined) return [];
  const result: McpCapability[] = [];
  for (const [name, raw] of Object.entries(servers)) {
    if (!isRecord(raw)) {
      ctx.issues.push({
        source: origin.source,
        scope: origin.scope,
        path: file,
        code: "unparsable-entry",
        message: `mcp server "${name}" must be a map`,
      });
      continue;
    }
    const capability = normalizeMcpEntry(name, raw, origin, ctx, { configFile: file });
    if (capability !== undefined) result.push(capability);
  }
  return result;
}
