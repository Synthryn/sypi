/**
 * Cursor capability finder: ~/.cursor/mcp.json + cwd/.cursor/mcp.json
 * (mcpServers map). Cursor ships no skills, commands, tools, hooks or
 * extensions in v1.
 */
import { join } from "node:path";
import { makeOrigin, type FinderContext } from "../context.ts";
import { scanMcpServersFile } from "../scanners.ts";
import { emptyScan, type DiscoveryScan } from "../types.ts";

export function findCursorCapabilities(ctx: FinderContext): DiscoveryScan {
  const scan = emptyScan();
  const userOrigin = makeOrigin("cursor", "user");
  const projectOrigin = makeOrigin("cursor", "project");
  scan.mcp.push(
    ...scanMcpServersFile(join(ctx.homeDir, ".cursor", "mcp.json"), userOrigin, ctx, {}),
  );
  scan.mcp.push(
    ...scanMcpServersFile(join(ctx.cwd, ".cursor", "mcp.json"), projectOrigin, ctx, {}),
  );
  return scan;
}
