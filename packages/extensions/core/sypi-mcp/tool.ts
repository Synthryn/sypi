/**
 * The one model-facing tool: a lazy op-dispatched MCP surface
 * (op: list|schema|call|resources|read). Its definition is constant size no
 * matter how many servers or tools are connected — per-tool schemas ride in
 * op:schema results rather than the request prefix — and with no spawnable
 * server configured it is never registered at all, so MCP off contributes
 * nothing to the prefix.
 */
import { Type } from "typebox";
import {
  genericToolCard,
  strArg,
  toolCardRenderers,
  type ExtensionAPI,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import { describeMcpError } from "./client.ts";
import type { McpClient, McpToolCallResult, McpToolDefinition } from "./client.ts";
import { findConnection, type McpState } from "./state.ts";
import { outputSchemaDrift } from "./validate.ts";

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  details: unknown;
  isError?: boolean;
};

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

/**
 * Warn-only outputSchema validation. If the server declared an
 * `outputSchema` and its `structuredContent` drifts from it, surface one warning
 * — never reject or drop a working-but-imperfect server's result.
 */
function warnOnOutputDrift(
  tool: McpToolDefinition,
  result: McpToolCallResult,
  serverName: string,
  ctx: ExtensionContext,
): void {
  const drift = outputSchemaDrift(tool.outputSchema, result.structuredContent);
  if (drift !== undefined) {
    ctx.ui.notify(`mcp: ${serverName}/${tool.name} — ${drift}`, "warning");
  }
}

/** `op:call` arguments ride as a free-form object; the server validates them. */
const MCP_PARAMETERS = Type.Object({
  op: Type.Union(
    [
      Type.Literal("list"),
      Type.Literal("schema"),
      Type.Literal("call"),
      Type.Literal("resources"),
      Type.Literal("read"),
    ],
    {
      description: "list tools; schema/call tool; resources list; read resource",
    },
  ),
  server: Type.Optional(
    Type.String({ description: "server name (op:schema, op:call, op:resources, op:read)" }),
  ),
  tool: Type.Optional(
    Type.String({ description: "tool name on that server (op:schema, op:call)" }),
  ),
  params: Type.Optional(
    Type.Object(
      {},
      {
        additionalProperties: true,
        description: "arguments for op:call, shaped by the tool's input schema (see op:schema)",
      },
    ),
  ),
  uri: Type.Optional(Type.String({ description: "resource URI (op:read)" })),
});

interface McpOpParams {
  op: "list" | "schema" | "call" | "resources" | "read";
  server?: string;
  tool?: string;
  params?: object;
  uri?: string;
}

function ok(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined };
}

function fail(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

function firstLine(text: string | undefined): string {
  return (text ?? "").split("\n")[0] ?? "";
}

function runList(state: McpState): ToolResult {
  const lines: string[] = [];
  for (const conn of state.connections.toSorted((a, b) => a.server.localeCompare(b.server))) {
    lines.push(`${conn.server} (${conn.tools.length} tool(s)):`);
    for (const tool of conn.tools) {
      const summary = firstLine(tool.description);
      lines.push(summary === "" ? `  ${tool.name}` : `  ${tool.name} — ${summary}`);
    }
  }
  for (const server of state.failed.toSorted((a, b) => a.server.localeCompare(b.server))) {
    lines.push(`${server.server}: unavailable — ${server.error}`);
  }
  for (const server of state.deferred.toSorted()) lines.push(`${server}: deferred — connecting`);
  if (lines.length === 0) return ok("no mcp servers connected");
  lines.push("", "fetch op:schema before a tool's first op:call; op:resources lists MCP resources");
  return ok(lines.join("\n"));
}

type FoundTool =
  | { ok: true; client: McpClient; tool: McpToolDefinition }
  | { ok: false; result: ToolResult };

function findTool(state: McpState, serverName: string, toolName: string): FoundTool {
  const conn = state.connections.find((c) => c.server === serverName);
  if (conn === undefined) {
    return {
      ok: false,
      result: fail(`mcp: unknown server "${serverName}" - op:list shows connected servers`),
    };
  }
  const tool = conn.tools.find((t) => t.name === toolName);
  if (tool === undefined) {
    return {
      ok: false,
      result: fail(`mcp: unknown tool "${toolName}" on "${serverName}" - op:list shows its tools`),
    };
  }
  return { ok: true, client: conn.client, tool };
}

async function runOp(
  state: McpState,
  params: McpOpParams,
  ctx: ExtensionContext,
): Promise<ToolResult> {
  if (params.op === "list") return runList(state);
  const serverName = params.server ?? "";
  if (params.op === "resources") {
    if (serverName === "")
      return fail("mcp: op:resources requires server - op:list shows connected servers");
    const connection = findConnection(state, serverName);
    if (connection === undefined)
      return fail(`mcp: unknown server "${serverName}" - op:list shows connected servers`);
    return ok(
      JSON.stringify(
        {
          server: serverName,
          resources: connection.resources,
          resourceTemplates: connection.resourceTemplates,
        },
        null,
        2,
      ),
    );
  }
  if (params.op === "read") {
    if (serverName === "" || params.uri === undefined || params.uri === "") {
      return fail("mcp: op:read requires server and uri - op:resources shows resource URIs");
    }
    const connection = findConnection(state, serverName);
    if (connection === undefined)
      return fail(`mcp: unknown server "${serverName}" - op:list shows connected servers`);
    try {
      return ok(JSON.stringify(await connection.client.readResource(params.uri), null, 2));
    } catch (error) {
      return fail(`mcp ${serverName} resource read failed: ${describeMcpError(error)}`);
    }
  }
  const toolName = params.tool ?? "";
  if (serverName === "" || toolName === "") {
    return fail(`mcp: op:${params.op} requires server and tool - op:list shows them`);
  }
  const found = findTool(state, serverName, toolName);
  if (!found.ok) return found.result;
  if (params.op === "schema") {
    const { tool } = found;
    return ok(
      JSON.stringify(
        {
          server: serverName,
          tool: tool.name,
          description: tool.description ?? "",
          inputSchema: tool.inputSchema ?? { type: "object" },
          ...(tool.outputSchema !== undefined ? { outputSchema: tool.outputSchema } : {}),
        },
        null,
        2,
      ),
    );
  }
  try {
    const callResult = await found.client.callTool(toolName, params.params ?? {});
    warnOnOutputDrift(found.tool, callResult, serverName, ctx);
    // Inlined verbatim: final core policy condenses oversized output after
    // extension transforms and spills the true original to a recovery file.
    return toToolResult(callResult);
  } catch (error) {
    return fail(`mcp ${serverName}/${toolName} failed: ${describeMcpError(error)}`);
  }
}

/**
 * Register the single model-facing `mcp` tool. It reads `state` live, so one
 * registration stays correct across reconnects, adds, and removals.
 */
export function registerMcpTool(api: ExtensionAPI, state: McpState): void {
  api.registerTool({
    name: "mcp",
    label: "MCP",
    description:
      "External MCP tools and resources. op:list, schema, call, resources, read. Fetch schema before call.",
    parameters: MCP_PARAMETERS,
    ...toolCardRenderers(
      "mcp",
      genericToolCard({
        target: (a): string => {
          const op = strArg(a, "op") ?? "";
          const server = strArg(a, "server");
          const tool = strArg(a, "tool");
          return server !== undefined && tool !== undefined ? `${op} ${server}/${tool}` : op;
        },
      }),
    ),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<ToolResult> {
      return runOp(state, params, ctx);
    },
  });
}
