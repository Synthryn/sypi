/**
 * `sypi mcp-serve`: run sypi's built-in coding tools as a stdio MCP server.
 *
 * Mirrors `claude mcp serve`. Register a client with:
 *
 *   claude mcp add --transport stdio sypi sypi mcp-serve
 *
 * or point an `.mcp.json` "mcpServers" entry at `{ "command": "sypi",
 * "args": ["mcp-serve"] }`. stdin/stdout are the MCP transport; diagnostics go
 * to stderr.
 */

import { getAgentDir } from "../config.ts";
import { startMcpServer } from "../core/mcp/index.ts";

interface ResolvedMcpServeArgs {
  readonly cwd: string;
  readonly profile?: string;
}

function resolveMcpServeArgs(args: readonly string[]): ResolvedMcpServeArgs {
  let cwd = process.cwd();
  let profile: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === undefined) continue;
    if (token === "--cwd") {
      const value = args[index + 1];
      if (value === undefined || value.length === 0 || value.startsWith("--")) {
        throw new Error("--cwd requires a value");
      }
      cwd = value;
      index += 1;
      continue;
    }
    if (token === "--profile") {
      const value = args[index + 1];
      if (value === undefined || value.length === 0 || value.startsWith("--")) {
        throw new Error("--profile requires a value");
      }
      profile = value;
      index += 1;
      continue;
    }
    throw new Error(`mcp-serve only accepts --cwd or --profile; received "${token}"`);
  }
  return profile === undefined ? { cwd } : { cwd, profile };
}

/** Serve sypi tools over MCP stdio until the client closes stdin. */
export async function runMcpServeCommand(args: readonly string[]): Promise<number> {
  let resolved: ResolvedMcpServeArgs;
  try {
    resolved = resolveMcpServeArgs(args);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`mcp-serve: ${message}\n`);
    return 2;
  }
  try {
    return await startMcpServer({
      cwd: resolved.cwd,
      agentDir: getAgentDir(),
      ...(resolved.profile === undefined ? {} : { profile: resolved.profile }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`mcp-serve: ${message}\n`);
    return 1;
  }
}
