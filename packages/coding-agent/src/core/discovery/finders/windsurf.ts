/**
 * Windsurf capability finder: ~/.codeium/windsurf/mcp.json +
 * cwd/.windsurf/mcp.json (mcpServers map).
 */
import { join } from "node:path";
import { makeOrigin, type FinderContext } from "../context.ts";
import { scanMcpServersFile } from "../scanners.ts";
import { emptyScan, type DiscoveryScan } from "../types.ts";

export function findWindsurfCapabilities(ctx: FinderContext): DiscoveryScan {
  const scan = emptyScan();
  const userOrigin = makeOrigin("windsurf", "user");
  const projectOrigin = makeOrigin("windsurf", "project");
  scan.mcp.push(
    ...scanMcpServersFile(
      join(ctx.homeDir, ".codeium", "windsurf", "mcp.json"),
      userOrigin,
      ctx,
      {},
    ),
  );
  scan.mcp.push(
    ...scanMcpServersFile(join(ctx.cwd, ".windsurf", "mcp.json"), projectOrigin, ctx, {}),
  );
  return scan;
}
