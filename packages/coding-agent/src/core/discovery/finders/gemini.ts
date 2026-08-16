/**
 * Gemini CLI capability finder: ~/.gemini + nearest project .gemini. Skills
 * under skills/, MCP servers from settings.json mcpServers, and extensions
 * from extensions/* dirs carrying a gemini-extension.json manifest. Nothing
 * here loads or executes extension code.
 */
import { join } from "node:path";
import { isRecord, makeOrigin, type FinderContext } from "../context.ts";
import {
  findProjectDir,
  listDirEntries,
  maybeJoin,
  readTextFileSafe,
  tryStat,
} from "../fs-utils.ts";
import { scanMcpServersFile, scanSkillsDir } from "../scanners.ts";
import {
  emptyScan,
  type CapabilityOrigin,
  type DiscoveryScan,
  type ExtensionCapability,
} from "../types.ts";

export function findGeminiCapabilities(ctx: FinderContext): DiscoveryScan {
  const scan = emptyScan();
  const userOrigin = makeOrigin("gemini", "user");
  const projectOrigin = makeOrigin("gemini", "project");
  const userDir = join(ctx.homeDir, ".gemini");
  const projectDir = findProjectDir(ctx.cwd, ".gemini");

  scan.skills.push(...scanSkillsDir(join(userDir, "skills"), userOrigin, ctx));
  scan.skills.push(...scanSkillsDir(maybeJoin(projectDir, "skills"), projectOrigin, ctx));
  scan.mcp.push(...scanMcpServersFile(join(userDir, "settings.json"), userOrigin, ctx, {}));
  scan.mcp.push(
    ...scanMcpServersFile(maybeJoin(projectDir, "settings.json"), projectOrigin, ctx, {}),
  );
  scan.extensions.push(...scanGeminiExtensions(join(userDir, "extensions"), userOrigin, ctx));
  scan.extensions.push(
    ...scanGeminiExtensions(maybeJoin(projectDir, "extensions"), projectOrigin, ctx),
  );
  return scan;
}

function scanGeminiExtensions(
  dir: string | undefined,
  origin: CapabilityOrigin,
  ctx: FinderContext,
): ExtensionCapability[] {
  if (dir === undefined) return [];
  const entries = listDirEntries(dir, origin.source, origin.scope, ctx.issues) ?? [];
  const result: ExtensionCapability[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    const stats = tryStat(full);
    if (stats === undefined || !stats.isDirectory()) continue;
    const manifestFile = join(full, "gemini-extension.json");
    const text = readTextFileSafe(manifestFile, origin.source, origin.scope, ctx.issues);
    if (text === undefined) continue;
    let manifest: Record<string, unknown> | undefined;
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed)) manifest = parsed;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.issues.push({
        source: origin.source,
        scope: origin.scope,
        path: manifestFile,
        code: "malformed-config",
        message: `invalid gemini-extension.json: ${message}`,
      });
      continue;
    }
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
  return result;
}
