/**
 * MCP server mode: expose sypi's built-in coding tools over the Model Context
 * Protocol stdio transport so other agents can drive sypi.
 *
 * Uses the official @modelcontextprotocol/sdk `Server` + `StdioServerTransport`.
 * The high-level `McpServer` wrapper is not used because its `registerTool()`
 * only accepts zod schemas; sypi's tools carry TypeBox schemas, which serialize
 * to JSON Schema directly. The low-level `Server` still owns the protocol
 * framing (initialize, ping, notifications, JSON-RPC), so only tools/list and
 * tools/call are implemented here.
 *
 * Stdio discipline: stdin/stdout are the MCP transport. Every diagnostic is
 * written to stderr; nothing writes to stdout outside the transport. This mode
 * runs before any stdout takeover, so `process.stdout.write` stays untouched.
 *
 * Permission gating mirrors the agent loop: every tools/call is authorized
 * through a ToolAuthority bound to the package-owned permission policy. There
 * is no interactive prompt in this mode, so anything the policy would escalate
 * to a prompt fails closed with a remedy, exactly as the interactive agent
 * denies until the user answers.
 */

import { mkdirSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  type CallToolRequest,
  CallToolRequestSchema,
  type CallToolResult,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import type { ImageContent, TextContent } from "@synthryn/sypi-ai";
import type { Static } from "typebox";
import { APP_NAME, VERSION } from "../../config.ts";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { checkToolArguments, healToolArguments } from "../json-heal.ts";
import { canAutoApprovePermission } from "../permission-auto-approval.ts";
import {
  createPermissionApprovalHost,
  readPermissionApprovalConfig,
} from "../permission-approval-provider.ts";
import { PermissionAuthorityService } from "../permission-authority-service.ts";
import { PermissionGuardStore } from "../permission-guard-store.ts";
import { PermissionRulesetStore, profilePermissionDirectory } from "../permission-ruleset-store.ts";
import { isProfileName, resolveEffectiveProfile } from "../profile.ts";
import { SessionManager } from "../session-manager.ts";
import { ToolAuthority } from "../tool-authority.ts";
import { createAllToolDefinitions, type ToolName } from "../tools/index.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "../trust-manager.ts";
import { typeboxSchemaToMcpInputSchema } from "./typebox-to-json-schema.ts";

/** The stable subset of sypi's built-in tools exposed over MCP. */
export const MCP_TOOL_NAMES: readonly ToolName[] = [
  "read",
  "bash",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
];

export interface McpServerOptions {
  /** Working directory for the exposed tools and permission policy. */
  readonly cwd: string;
  /** Agent state root; permission rulesets and trust decisions live here. */
  readonly agentDir: string;
  /** Optional profile override for a standalone MCP process. */
  readonly profile?: string;
}

interface McpToolHandle {
  readonly definition: ReturnType<typeof createAllToolDefinitions>[ToolName];
  readonly inputSchema: ReturnType<typeof typeboxSchemaToMcpInputSchema>;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toMcpErrorResult(message: string): CallToolResult {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

/** MCP accepts text and image content; both pass through from sypi tool results. */
function toMcpContent(content: readonly (TextContent | ImageContent)[]): CallToolResult["content"] {
  return content.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : { type: "image", data: part.data, mimeType: part.mimeType },
  );
}

/**
 * Run the MCP stdio server until the client closes stdin.
 * Resolves with a process exit code once the transport has shut down.
 */
export async function startMcpServer(options: McpServerOptions): Promise<number> {
  const { cwd, agentDir } = options;

  const trustStore = new ProjectTrustStore(agentDir);
  if (options.profile !== undefined && !isProfileName(options.profile)) {
    throw new Error(`invalid profile name ${JSON.stringify(options.profile)}`);
  }
  const isProjectTrusted = (): boolean =>
    !hasTrustRequiringProjectResources(cwd) || trustStore.get(cwd) === true;
  const profile =
    options.profile ??
    resolveEffectiveProfile({
      cwd,
      agentDir,
      projectTrusted: isProjectTrusted(),
    }).name;
  const permissionDirectory = () => profilePermissionDirectory({ agentDir, profile });

  // Mirror the session's permission authority, minus the interactive prompt:
  // anything the policy escalates to a prompt is denied with a remedy.
  const permissionRulesetStore = new PermissionRulesetStore({
    directory: permissionDirectory,
  });
  // The service owns the taint state the approval fast path has to see, and it
  // needs the host to exist first; the closure only runs once both are built.
  let permissionAuthorityService: PermissionAuthorityService | undefined;
  const permissionApprovalHost = createPermissionApprovalHost({
    cwd,
    agentDir,
    isProjectTrusted,
    autoApprove: (operation) =>
      canAutoApprovePermission(
        readPermissionApprovalConfig({ cwd, agentDir, projectTrusted: isProjectTrusted() }),
        operation.query,
        operation.commands,
        operation.cwd,
        permissionAuthorityService?.quarantineState() ?? { tainted: true },
      ),
    remember: async (operation) => {
      mkdirSync(permissionDirectory(), { recursive: true, mode: 0o700 });
      permissionRulesetStore.append(operation.ruleset, operation.rule);
      return true;
    },
  });
  const authority = new ToolAuthority();
  permissionAuthorityService = new PermissionAuthorityService({
    approvalHost: permissionApprovalHost,
    rulesets: permissionRulesetStore,
    guards: new PermissionGuardStore({ directory: permissionDirectory }),
    agentDir,
  });
  authority.bindPermissionAuthorityService(permissionAuthorityService);

  // The built-in tools only read cwd, model, sessionManager, thinkingLevel, and
  // isProjectTrusted from ctx; the rest of the interface exists for extensions,
  // which never run here. Same seam as tool-definition-wrapper's ctxFactory.
  const sessionManager = SessionManager.inMemory(cwd);
  const toolContext = {
    cwd,
    model: undefined,
    thinkingLevel: undefined,
    sessionManager,
    isProjectTrusted,
  } as unknown as ExtensionContext;

  const definitions = createAllToolDefinitions(cwd);
  const tools = new Map<string, McpToolHandle>();
  for (const name of MCP_TOOL_NAMES) {
    const definition = definitions[name];
    tools.set(name, {
      definition,
      inputSchema: typeboxSchemaToMcpInputSchema(definition.parameters),
    });
  }

  const server = new Server(
    { name: `${APP_NAME}-mcp`, version: VERSION },
    { capabilities: { tools: {} } },
  );
  // oxlint-disable-next-line unicorn/prefer-add-event-listener -- SDK Server exposes only the onerror property; it has no addEventListener or .on() API.
  server.onerror = (error) => {
    process.stderr.write(`mcp-serve: ${describeError(error)}\n`);
  };

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [...tools.entries()].map(([name, tool]) => ({
      name,
      description: tool.definition.description,
      inputSchema: tool.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request: CallToolRequest) => {
    const name = request.params.name;
    const tool = tools.get(name);
    if (tool === undefined) {
      throw new McpError(ErrorCode.InvalidParams, `Tool ${name} not found`);
    }

    const rawArgs = request.params.arguments ?? {};
    const rawToolCallId = request.params["_meta"]?.["sypiToolCallId"];
    const toolCallId = typeof rawToolCallId === "string" ? rawToolCallId : `mcp-${name}`;

    const decision = await authority.authorize({
      tool: name,
      toolCallId,
      args: rawArgs,
      cwd,
      projectTrusted: isProjectTrusted(),
      notify: (message, level) => {
        process.stderr.write(`mcp-serve: ${level}: ${message}\n`);
      },
    });
    if (!decision.authorized) {
      return toMcpErrorResult(`sypi permission: ${decision.reason ?? "not approved"}`);
    }

    try {
      // `createAllToolDefinitions` returns a heterogeneous Record; indexing
      // by ToolName yields a union of distinct ToolDefinition instances, and
      // calling a union member's parameterized methods cannot type-check.
      // Narrow to a single ToolDefinition whose TParams spans the union (the
      // same variance bridge defineTool applies); runtime value is unchanged.
      const definition = tool.definition as ToolDefinition<typeof tool.definition.parameters>;
      const healed = healToolArguments(rawArgs, definition.parameters);
      const prepared =
        definition.prepareArguments?.(healed) ?? (healed as Static<typeof definition.parameters>);
      const check = checkToolArguments(name, prepared, definition.parameters);
      if (!check.ok) {
        return toMcpErrorResult(check.message);
      }
      const executionArgs =
        (await definition.prepareExecutionArguments?.(prepared, undefined, toolContext)) ??
        prepared;
      const result = await definition.execute(
        toolCallId,
        executionArgs,
        undefined,
        undefined,
        toolContext,
      );
      return { content: toMcpContent(result.content) };
    } catch (error) {
      return toMcpErrorResult(describeError(error));
    }
  });

  const transport = new StdioServerTransport();

  return await new Promise<number>((resolve) => {
    let settled = false;
    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      resolve(code);
    };

    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- SDK Server exposes only the onclose property; it has no addEventListener or .on() API.
    server.onclose = () => finish(0);
    const onStdinEnd = (): void => {
      void server.close().then(
        () => finish(0),
        () => finish(0),
      );
    };
    process.stdin.on("end", onStdinEnd);

    server.connect(transport).catch((error) => {
      process.stderr.write(`mcp-serve: failed to start transport: ${describeError(error)}\n`);
      finish(1);
    });
  });
}
