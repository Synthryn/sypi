/**
 * The live per-session MCP state. Every configured server sits in exactly one
 * bucket: connected, failed (spawn/handshake error or a mid-session drop),
 * inactive (configured but not spawnable), or deferred (still connecting past
 * the startup gate). The model-facing tool, the prompt commands, and the
 * `/mcp` board all read this one object live, so a server that connects or
 * dies later is reflected without re-registering anything.
 */
import type { McpClient, McpPromptDefinition, McpToolDefinition } from "./client.ts";
import type { InactiveServer, ServerConfig } from "./validate.ts";

export interface Connection {
  server: string;
  /** The server's `tools/list` result, held here for op:list/op:schema/op:call. */
  tools: McpToolDefinition[];
  prompts: McpPromptDefinition[];
  resources: Array<{ uri: string; name: string; description?: string; mimeType?: string }>;
  resourceTemplates: Array<{
    uriTemplate: string;
    name: string;
    description?: string;
    mimeType?: string;
  }>;
  client: McpClient;
  /** Transport kind of the connected server (surfaced as a `/mcp` column). */
  transport?: ServerConfig["transport"];
  /** True when the config opts into the full host env (marked on the board). */
  inheritEnv?: boolean;
}

/** A server that was spawnable but errored during spawn/handshake. */
export interface FailedServer {
  server: string;
  error: string;
  /** Transport kind of the server that failed (surfaced as a `/mcp` column). */
  transport?: ServerConfig["transport"];
  /** True when the config opts into the full host env (marked on the board). */
  inheritEnv?: boolean;
}

export interface McpState {
  /** Active profile as of the connect pass (empty before the first session_start). */
  profileName: string;
  connections: Connection[];
  inactive: InactiveServer[];
  failed: FailedServer[];
  deferred: string[];
}

export function findConnection(state: McpState, serverName: string): Connection | undefined {
  return state.connections.find((connection) => connection.server === serverName);
}
