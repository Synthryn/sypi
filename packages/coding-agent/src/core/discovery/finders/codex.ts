/**
 * Codex capability finder: ~/.codex + nearest project .codex. Skills under
 * skills/, commands under commands/, extensions under extensions/, and MCP
 * servers from config.toml [mcp_servers.NAME] tables. config.toml is read
 * with the minimal parser in ../toml.ts (the repo has no TOML dependency); a
 * malformed file becomes a malformed-config issue, never a throw.
 */
import { join } from "node:path";
import { makeOrigin, type FinderContext } from "../context.ts";
import { errorMessage, findProjectDir, maybeJoin, readTextFileSafe } from "../fs-utils.ts";
import { normalizeMcpEntry } from "../mcp-common.ts";
import { scanCommandsDir, scanExtensionDir, scanSkillsDir } from "../scanners.ts";
import { isTomlTable, parseToml, type TomlValue } from "../toml.ts";
import {
  emptyScan,
  type CapabilityOrigin,
  type DiscoveryScan,
  type McpCapability,
} from "../types.ts";

export function findCodexCapabilities(ctx: FinderContext): DiscoveryScan {
  const scan = emptyScan();
  const userOrigin = makeOrigin("codex", "user");
  const projectOrigin = makeOrigin("codex", "project");
  const userDir = join(ctx.homeDir, ".codex");
  const projectDir = findProjectDir(ctx.cwd, ".codex");

  scan.skills.push(...scanSkillsDir(join(userDir, "skills"), userOrigin, ctx));
  scan.skills.push(...scanSkillsDir(maybeJoin(projectDir, "skills"), projectOrigin, ctx));
  scan.commands.push(...scanCommandsDir(join(userDir, "commands"), userOrigin, ctx));
  scan.commands.push(...scanCommandsDir(maybeJoin(projectDir, "commands"), projectOrigin, ctx));
  scan.extensions.push(...scanExtensionDir(join(userDir, "extensions"), userOrigin, ctx));
  scan.extensions.push(
    ...scanExtensionDir(maybeJoin(projectDir, "extensions"), projectOrigin, ctx),
  );
  scan.mcp.push(...scanCodexConfig(join(userDir, "config.toml"), userOrigin, ctx));
  scan.mcp.push(...scanCodexConfig(maybeJoin(projectDir, "config.toml"), projectOrigin, ctx));
  return scan;
}

function scanCodexConfig(
  file: string | undefined,
  origin: CapabilityOrigin,
  ctx: FinderContext,
): McpCapability[] {
  if (file === undefined) return [];
  const text = readTextFileSafe(file, origin.source, origin.scope, ctx.issues);
  if (text === undefined) return [];
  let parsed: Record<string, TomlValue>;
  try {
    parsed = parseToml(text);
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
  const servers = parsed["mcp_servers"];
  if (!isTomlTable(servers)) return [];
  const result: McpCapability[] = [];
  for (const [name, raw] of Object.entries(servers)) {
    if (!isTomlTable(raw)) {
      ctx.issues.push({
        source: origin.source,
        scope: origin.scope,
        path: file,
        code: "unparsable-entry",
        message: `mcp server "${name}" must be a table`,
      });
      continue;
    }
    const capability = normalizeMcpEntry(name, raw, origin, ctx, {
      configFile: file,
      urlInfer: "http",
    });
    if (capability !== undefined) result.push(capability);
  }
  return result;
}
