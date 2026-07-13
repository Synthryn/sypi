/**
 * jardopi-mcp — one generic MCP client (PLAN ext #15, I1).
 *
 * Pi has no native MCP. This extension connects to the MCP servers configured
 * in the ACTIVE profile (`profile.mcp`) and surfaces each server's tools into
 * Pi under a namespaced name `<server>__<tool>`, routing calls back to that
 * server's `tools/call`. Which servers are active is decided per profile — a
 * server absent from the active profile, marked `enabled: false`, or gated to
 * other profiles surfaces nothing. Native rebuilds (codegraph, fff) do NOT go
 * through MCP; this is only for genuinely external servers.
 *
 * The transport is injected (see `./client.ts`) so the whole flow is testable
 * against an in-memory fake server with no subprocess. A server that fails to
 * start or handshake is logged via `ctx.ui.notify` and skipped — it never
 * crashes the extension or the other servers.
 */
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { activeProfile, readProfile } from "../../core/index.ts";
import type { Profile } from "../../core/index.ts";
import { McpClient, spawnStdioTransport } from "./client.ts";
import type {
  McpClientOptions,
  McpToolCallResult,
  McpToolDefinition,
  McpTransport,
  SpawnConfig,
} from "./client.ts";

/** Injected seams: how to open a transport, and (optionally) the clock/client. */
export interface McpDeps {
  spawn: (config: SpawnConfig) => McpTransport;
  timeoutMs?: number;
}

interface ServerConfig {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string> | undefined;
}

interface Connection {
  server: string;
  toolCount: number;
  client: McpClient;
}

interface McpState {
  connections: Connection[];
}

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  details: unknown;
  isError?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function toStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Parse one `profile.mcp[name]` entry into a spawnable config, applying the
 * per-profile gates. Returns undefined when the entry is malformed or gated
 * off (disabled, or its `profiles` allowlist excludes the active profile).
 */
function parseServerConfig(
  name: string,
  raw: unknown,
  activeName: string,
): ServerConfig | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw["enabled"] === false) return undefined;
  const gate = toStringArray(raw["profiles"]);
  if (gate.length > 0 && !gate.includes(activeName)) return undefined;
  const command = raw["command"];
  if (typeof command !== "string" || command === "") return undefined;
  return {
    name,
    command,
    args: toStringArray(raw["args"]),
    env: toStringRecord(raw["env"]),
  };
}

/** All active servers for a profile, sorted by name for stable ordering. */
export function activeServers(profile: Profile | undefined, activeName: string): ServerConfig[] {
  if (profile?.mcp === undefined) return [];
  const servers: ServerConfig[] = [];
  for (const [name, raw] of Object.entries(profile.mcp)) {
    const config = parseServerConfig(name, raw, activeName);
    if (config !== undefined) servers.push(config);
  }
  return servers.toSorted((a, b) => a.name.localeCompare(b.name));
}

/** MCP `inputSchema` is JSON Schema; Pi forwards `parameters` to the model verbatim. */
function asSchema(inputSchema: unknown): TSchema {
  if (isRecord(inputSchema)) {
    // A tool's inputSchema is already valid JSON Schema; reuse it as the
    // TypeBox parameters. Pi does not re-validate custom-tool arguments at
    // runtime, so a plain JSON Schema object is sufficient here.
    return inputSchema as unknown as TSchema;
  }
  return Type.Object({});
}

function toToolResult(result: McpToolCallResult): ToolResult {
  const content = result.content.map((block) =>
    typeof block.text === "string"
      ? { type: "text" as const, text: block.text }
      : { type: "text" as const, text: JSON.stringify(block) },
  );
  return {
    content: content.length > 0 ? content : [{ type: "text", text: "(no content)" }],
    details: result,
    isError: result.isError,
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function registerMcpTool(
  pi: ExtensionAPI,
  serverName: string,
  client: McpClient,
  tool: McpToolDefinition,
): void {
  pi.registerTool({
    name: `${serverName}__${tool.name}`,
    label: `MCP ${serverName}/${tool.name}`,
    description: tool.description ?? `MCP tool "${tool.name}" from server "${serverName}".`,
    parameters: asSchema(tool.inputSchema),
    async execute(_toolCallId, params): Promise<ToolResult> {
      try {
        return toToolResult(await client.callTool(tool.name, params));
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `mcp ${serverName}/${tool.name} failed: ${describeError(error)}`,
            },
          ],
          details: undefined,
          isError: true,
        };
      }
    },
  });
}

async function connectServers(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
): Promise<void> {
  const activeName = activeProfile(ctx.cwd);
  const servers = activeServers(readProfile(activeName), activeName);
  for (const server of servers) {
    try {
      const spawnConfig: SpawnConfig = { command: server.command, args: server.args };
      if (server.env !== undefined) spawnConfig.env = server.env;
      const clientOptions: McpClientOptions = {};
      if (deps.timeoutMs !== undefined) clientOptions.timeoutMs = deps.timeoutMs;
      const client = new McpClient(deps.spawn(spawnConfig), clientOptions);
      await client.initialize();
      const tools = await client.listTools();
      for (const tool of tools) registerMcpTool(pi, server.name, client, tool);
      state.connections.push({ server: server.name, toolCount: tools.length, client });
    } catch (error) {
      ctx.ui.notify(
        `mcp: server "${server.name}" unavailable — ${describeError(error)}`,
        "warning",
      );
    }
  }
}

/**
 * Wire the extension against injected deps. Connects on the first
 * `session_start` (when a ctx exists for notifications and cwd resolution),
 * exposes `/mcp`, and closes clients on shutdown.
 */
export function activate(pi: ExtensionAPI, deps: McpDeps): void {
  const state: McpState = { connections: [] };
  let started = false;

  pi.on("session_start", async (_event, ctx): Promise<void> => {
    if (started) return;
    started = true;
    await connectServers(pi, ctx, deps, state);
  });

  pi.registerCommand("mcp", {
    description: "List active MCP server connections and their tool counts",
    handler: async (_args, ctx): Promise<void> => {
      if (state.connections.length === 0) {
        ctx.ui.notify("mcp: no active connections", "info");
        return;
      }
      const lines = state.connections
        .toSorted((a, b) => a.server.localeCompare(b.server))
        .map((conn) => `  ${conn.server}: ${conn.toolCount} tool(s)`);
      ctx.ui.notify(`mcp connections:\n${lines.join("\n")}`, "info");
    },
  });

  pi.on("session_shutdown", (): void => {
    for (const conn of state.connections) conn.client.close();
    state.connections = [];
    started = false;
  });
}

export default function (pi: ExtensionAPI): void {
  activate(pi, { spawn: spawnStdioTransport });
}
