/**
 * Root mcp.json finder: cwd/mcp.json wins over cwd/.mcp.json
 * (first-config-wins). Entries are treated as root/project scope with
 * priority 85 — above every harness, below SyPi-native.
 */
import { join } from "node:path";
import { makeOrigin, type FinderContext } from "../context.ts";
import { firstExisting } from "../fs-utils.ts";
import { scanMcpServersFile } from "../scanners.ts";
import { emptyScan, type DiscoveryScan } from "../types.ts";

export function findMcpJsonCapabilities(ctx: FinderContext): DiscoveryScan {
  const scan = emptyScan();
  const origin = makeOrigin("mcp-json", "project");
  scan.mcp.push(
    ...scanMcpServersFile(
      firstExisting([join(ctx.cwd, "mcp.json"), join(ctx.cwd, ".mcp.json")]),
      origin,
      ctx,
      {},
    ),
  );
  return scan;
}
