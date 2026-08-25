/**
 * VS Code capability finder: ~/.vscode/mcp.json + cwd/.vscode/mcp.json. VS
 * Code's mcp.json uses a "servers" key instead of the canonical
 * "mcpServers".
 */
import { join } from "node:path";
import { makeOrigin, type FinderContext } from "../context.ts";
import { scanMcpServersFile } from "../scanners.ts";
import { emptyScan, type DiscoveryScan } from "../types.ts";

export function findVscodeCapabilities(ctx: FinderContext): DiscoveryScan {
  const scan = emptyScan();
  const userOrigin = makeOrigin("vscode", "user");
  const projectOrigin = makeOrigin("vscode", "project");
  scan.mcp.push(
    ...scanMcpServersFile(join(ctx.homeDir, ".vscode", "mcp.json"), userOrigin, ctx, {
      serversKey: "servers",
    }),
  );
  scan.mcp.push(
    ...scanMcpServersFile(join(ctx.cwd, ".vscode", "mcp.json"), projectOrigin, ctx, {
      serversKey: "servers",
    }),
  );
  return scan;
}
