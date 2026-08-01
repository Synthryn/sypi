/**
 * sypi-mcp — one generic MCP client (Pi has no native MCP), surfaced to the
 * model as a single `mcp` tool (op: list|schema|call). Per-tool schemas load
 * lazily through op:schema — they ride in tool results, never the request
 * prefix — and a profile with no spawnable server registers nothing at all, so
 * MCP off costs zero prefix tokens. Servers come from the ACTIVE profile
 * (`profile.mcp`); absent, `enabled:false`, or profile-gated entries surface
 * nothing. Native rebuilds (codegraph) do NOT go through MCP. A server
 * that fails to start or handshake is notified and skipped, never crashing its
 * siblings; the transport is injected (`./client.ts`) so the flow tests headless.
 */
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import { activeProfile, readProfile, resolveProfile, writeProfile } from "../../core/profile.ts";
import { boundTheme } from "../../core/tui/span.ts";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/toolcard.ts";
import { mountBoard, pickValue } from "../../core/tui/board.ts";
import { type FormStep, runForm } from "../../core/tui/form.ts";
import type { SelectItem } from "@synthryn/sypi-tui";
import type { Profile } from "../../core/profile.ts";
import type { McpBoardAction, McpRow } from "./board.ts";
import { BOARD_HINT, createMcpBoard } from "./board.ts";
import { createHttpTransport, McpClient, spawnStdioTransport } from "./client.ts";
import type {
  HttpTransportConfig,
  McpClientOptions,
  McpPromptDefinition,
  McpToolCallResult,
  McpToolDefinition,
  McpTransport,
  SpawnConfig,
} from "./client.ts";
import { outputSchemaDrift } from "./validate.ts";

/** Injected seams: how to open each transport, and (optionally) the timeout. */
export interface McpDeps {
  spawn: (config: SpawnConfig) => McpTransport;
  /** Open a streamable-http transport; defaults to `createHttpTransport`. */
  spawnHttp?: (config: HttpTransportConfig) => McpTransport;
  timeoutMs?: number;
  startupGateMs?: number;
}

/** A spawnable stdio server (`command` + `args`). */
interface StdioServerConfig {
  transport: "stdio";
  name: string;
  command: string;
  args: string[];
}

/** A remote streamable-http server. */
interface HttpServerConfig {
  transport: "http";
  name: string;
  url: string;
}

type ServerConfig = StdioServerConfig | HttpServerConfig;

interface Connection {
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
}

/** Why a configured server surfaced nothing (it was never spawned). */
type InactiveReason =
  | { kind: "disabled" }
  | { kind: "gated"; profiles: string[] }
  | { kind: "malformed"; detail: string };

/** A `profile.mcp` entry that was skipped before any connection attempt. */
interface InactiveServer {
  name: string;
  reason: InactiveReason;
}

/** A server that was spawnable but errored during spawn/handshake. */
interface FailedServer {
  server: string;
  error: string;
  /** Transport kind of the server that failed (surfaced as a `/mcp` column). */
  transport?: ServerConfig["transport"];
}

interface McpState {
  /** Active profile as of the connect pass (empty before the first session_start). */
  profileName: string;
  connections: Connection[];
  inactive: InactiveServer[];
  failed: FailedServer[];
  deferred: string[];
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

type ClassifiedServer =
  | { status: "active"; config: ServerConfig }
  | { status: "inactive"; inactive: InactiveServer };

/**
 * Classify one `profile.mcp[name]` entry: either a spawnable config, or an
 * inactive server carrying why it was skipped. Precedence: `enabled:false`,
 * then a profile gate, then a missing command.
 */
function classifyServer(name: string, raw: unknown, activeName: string): ClassifiedServer {
  if (!isRecord(raw)) {
    return {
      status: "inactive",
      inactive: { name, reason: { kind: "malformed", detail: "config is not an object" } },
    };
  }
  if (raw["enabled"] === false) {
    return { status: "inactive", inactive: { name, reason: { kind: "disabled" } } };
  }
  const gate = toStringArray(raw["profiles"]);
  if (gate.length > 0 && !gate.includes(activeName)) {
    return { status: "inactive", inactive: { name, reason: { kind: "gated", profiles: gate } } };
  }
  const command = raw["command"];
  if (typeof command === "string" && command !== "") {
    return {
      status: "active",
      config: {
        transport: "stdio",
        name,
        command,
        args: toStringArray(raw["args"]),
      },
    };
  }
  const url = raw["url"];
  if (typeof url === "string" && url !== "") {
    return {
      status: "active",
      config: { transport: "http", name, url },
    };
  }
  return {
    status: "inactive",
    inactive: { name, reason: { kind: "malformed", detail: 'missing "command" or "url"' } },
  };
}

/** Active + inactive split of a profile's `mcp` map, each sorted by name. */
export interface ClassifiedServers {
  active: ServerConfig[];
  inactive: InactiveServer[];
}

/**
 * Split a profile's configured MCP servers into the ones that will be spawned
 * and the ones skipped (with reason). This is what lets `/mcp` surface the
 * gated/disabled/malformed servers instead of dropping them silently.
 */
export function classifyServers(
  profile: Profile | undefined,
  activeName: string,
): ClassifiedServers {
  const active: ServerConfig[] = [];
  const inactive: InactiveServer[] = [];
  if (profile?.mcp !== undefined) {
    for (const [name, raw] of Object.entries(profile.mcp)) {
      const classified = classifyServer(name, raw, activeName);
      if (classified.status === "active") active.push(classified.config);
      else inactive.push(classified.inactive);
    }
  }
  return {
    active: active.toSorted((a, b) => a.name.localeCompare(b.name)),
    inactive: inactive.toSorted((a, b) => a.name.localeCompare(b.name)),
  };
}

/** All active (spawnable) servers for a profile, sorted by name. */
export function activeServers(profile: Profile | undefined, activeName: string): ServerConfig[] {
  return classifyServers(profile, activeName).active;
}

/** Resolve MCP servers from core's active-profile and trusted-project layers. */
export function resolveServers(
  cwd: string,
  projectTrusted = false,
): ClassifiedServers & { profileName: string } {
  const profileName = activeProfile(cwd, projectTrusted);
  return {
    ...classifyServers(resolveProfile(cwd, projectTrusted), profileName),
    profileName,
  };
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

// ── the one model-facing tool: a lazy op-dispatched MCP surface ──────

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

function findConnection(state: McpState, serverName: string): Connection | undefined {
  return state.connections.find((connection) => connection.server === serverName);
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
      return fail(`mcp ${serverName} resource read failed: ${describeError(error)}`);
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
    return fail(`mcp ${serverName}/${toolName} failed: ${describeError(error)}`);
  }
}

function promptCommandName(server: string, prompt: string): string {
  return `mcp:${server}:${prompt}`;
}

function promptArguments(
  definition: McpPromptDefinition,
  raw: string,
): Record<string, string> | undefined {
  const values = raw.trim() === "" ? [] : raw.trim().split(/\s+/);
  const required = definition.arguments.filter((argument) => argument.required).length;
  if (values.length < required || values.length > definition.arguments.length) return undefined;
  return Object.fromEntries(
    definition.arguments
      .slice(0, values.length)
      .map((argument, index) => [argument.name, values[index] ?? ""]),
  );
}

function promptText(result: Awaited<ReturnType<McpClient["getPrompt"]>>): string {
  const text = result.messages.flatMap((message) => {
    if (!isRecord(message.content) || typeof message.content["text"] !== "string") return [];
    return [`${message.role}: ${message.content["text"]}`];
  });
  return text.join("\n\n");
}

function registerPromptCommands(
  pi: ExtensionAPI,
  state: McpState,
  registered: Set<string>,
  server: string,
  prompts: readonly McpPromptDefinition[],
): void {
  for (const prompt of prompts) {
    const name = promptCommandName(server, prompt.name);
    if (registered.has(name)) continue;
    registered.add(name);
    pi.registerCommand(name, {
      description: prompt.description ?? `MCP prompt from ${server}`,
      handler: async (raw, ctx): Promise<void> => {
        const connection = findConnection(state, server);
        const current = connection?.prompts.find((entry) => entry.name === prompt.name);
        if (connection === undefined || current === undefined) {
          ctx.ui.notify(
            `mcp: prompt ${server}/${prompt.name} unavailable - reconnect server`,
            "warning",
          );
          return;
        }
        const args = promptArguments(current, raw);
        if (args === undefined) {
          const hint = current.arguments
            .map((argument) => (argument.required ? `<${argument.name}>` : `[${argument.name}]`))
            .join(" ");
          ctx.ui.notify(
            `mcp: prompt ${server}/${prompt.name} expects ${hint || "no arguments"}`,
            "warning",
          );
          return;
        }
        try {
          const text = promptText(await connection.client.getPrompt(current.name, args));
          if (text === "") {
            ctx.ui.notify(`mcp: prompt ${server}/${prompt.name} returned no text`, "warning");
            return;
          }
          pi.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: "steer" });
        } catch (error) {
          ctx.ui.notify(
            `mcp: prompt ${server}/${prompt.name} failed: ${describeError(error)}`,
            "warning",
          );
        }
      },
    });
  }
}

/**
 * Register the single model-facing `mcp` tool. Its definition is constant size
 * no matter how many servers or tools are connected — per-tool schemas ride in
 * op:schema results rather than the request prefix — and with no spawnable
 * server configured it is never registered at all, so MCP off contributes
 * nothing to the prefix.
 */
function registerMcpTool(pi: ExtensionAPI, state: McpState): void {
  pi.registerTool({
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

/** Open the transport a classified-active server needs (stdio spawn or http POST). */
function openTransport(deps: McpDeps, server: ServerConfig): McpTransport {
  if (server.transport === "http") {
    const spawnHttp = deps.spawnHttp ?? createHttpTransport;
    return spawnHttp({ url: server.url });
  }
  return deps.spawn({ command: server.command, args: server.args });
}

/**
 * Spawn one classified-active server, registering its tools on success or
 * recording it in `state.failed` (with a warning notify) on failure. The one
 * connect path shared by the bulk `connectServers` pass and `reconnectOne`.
 */
async function connectOneServer(
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
  server: ServerConfig,
  onPrompts: (server: string, prompts: readonly McpPromptDefinition[]) => void,
): Promise<void> {
  try {
    const clientOptions: McpClientOptions = {};
    if (deps.timeoutMs !== undefined) clientOptions.timeoutMs = deps.timeoutMs;
    const client = new McpClient(openTransport(deps, server), clientOptions);
    await client.initialize();
    const tools = await client.listTools();
    const [prompts, resources, resourceTemplates] = await Promise.all([
      client.supportsPrompts ? client.listPrompts() : Promise.resolve([]),
      client.supportsResources ? client.listResources() : Promise.resolve([]),
      client.supportsResources ? client.listResourceTemplates() : Promise.resolve([]),
    ]);
    state.connections.push({
      server: server.name,
      tools,
      prompts,
      resources,
      resourceTemplates,
      client,
      transport: server.transport,
    });
    onPrompts(server.name, prompts);
  } catch (error) {
    const message = describeError(error);
    state.failed.push({ server: server.name, error: message, transport: server.transport });
    ctx.ui.notify(`mcp: server "${server.name}" unavailable — ${message}`, "warning");
  } finally {
    state.deferred = state.deferred.filter((name) => name !== server.name);
  }
}

async function connectServers(
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
  ensureTool: () => void,
  onPrompts: (server: string, prompts: readonly McpPromptDefinition[]) => void,
): Promise<void> {
  const resolved = resolveServers(ctx.cwd, ctx.isProjectTrusted());
  const { active, inactive } = resolved;
  state.profileName = resolved.profileName;
  state.inactive = inactive;
  if (active.length > 0) ensureTool();
  const pending = active.map((server) => connectOneServer(ctx, deps, state, server, onPrompts));
  const finished = Promise.all(pending).then(() => true);
  const gate = new Promise<false>((resolve) =>
    setTimeout(() => resolve(false), deps.startupGateMs ?? 250),
  );
  if (!(await Promise.race([finished, gate]))) {
    state.deferred = active
      .filter(
        (server) =>
          !state.connections.some((connection) => connection.server === server.name) &&
          !state.failed.some((failed) => failed.server === server.name),
      )
      .map((server) => server.name);
  }
}

/**
 * Reconnect exactly one named server (the `/mcp` board's Enter action): close
 * its existing client, drop it from whichever state list it's in, re-classify
 * against the current profile, and re-spawn via `connectOneServer`.
 */
async function reconnectOne(
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
  ensureTool: () => void,
  onPrompts: (server: string, prompts: readonly McpPromptDefinition[]) => void,
  name: string,
): Promise<void> {
  const existing = state.connections.find((conn) => conn.server === name);
  existing?.client.close();
  state.connections = state.connections.filter((conn) => conn.server !== name);
  state.failed = state.failed.filter((server) => server.server !== name);
  state.inactive = state.inactive.filter((server) => server.name !== name);

  const resolved = resolveServers(ctx.cwd, ctx.isProjectTrusted());
  state.profileName = resolved.profileName;
  const classified = [...resolved.active, ...resolved.inactive].find(
    (server) => server.name === name,
  );
  if (classified === undefined) return;
  if ("reason" in classified) {
    state.inactive.push(classified);
    return;
  }
  ensureTool();
  await connectOneServer(ctx, deps, state, classified, onPrompts);
}

/** One-line explanation of why a configured server is inactive. */
function formatInactiveReason(reason: InactiveReason, activeName: string): string {
  switch (reason.kind) {
    case "disabled":
      return 'disabled ("enabled": false)';
    case "gated":
      return `gated — active profile "${activeName}" not in [${reason.profiles.join(", ")}]`;
    case "malformed":
      return `ignored — ${reason.detail}`;
  }
}

/**
 * The `/mcp` board's rows: one per configured server (connected,
 * failed-to-start, or inactive), sorted by name. `detail` carries the full
 * text (never truncated) shown in the board's hovered-row panel.
 */
export function buildServerRows(state: McpState): McpRow[] {
  const rows: McpRow[] = [];
  for (const conn of state.connections) {
    const detail = `${conn.tools.length} tool(s)`;
    rows.push({
      name: conn.server,
      status: "active",
      subtitle: detail,
      detail,
      ...(conn.transport !== undefined ? { transport: conn.transport } : {}),
    });
  }
  for (const server of state.failed) {
    rows.push({
      name: server.server,
      status: "failed",
      subtitle: server.error,
      detail: server.error,
      ...(server.transport !== undefined ? { transport: server.transport } : {}),
    });
  }
  for (const server of state.inactive) {
    const reason = formatInactiveReason(server.reason, state.profileName);
    rows.push({ name: server.name, status: "inactive", subtitle: reason, detail: reason });
  }
  return rows.toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Where new servers come from: the interactive add flow, no hand-edited JSON. */
function howToAddHint(profileName: string): string {
  return [
    "add a server from the /mcp board (press a) — no JSON to hand-edit",
    `servers are stored under "mcp" in sypi/profiles/${profileName}.json`,
  ].join("\n");
}

/**
 * Render the full `/mcp` status: active connections, configured-but-inactive
 * servers (with reason), failed-to-start servers (with error), and a how-to-add
 * hint. Distinguishes 0-configured from gated/disabled from failed-to-start.
 */
export function renderMcpStatus(state: McpState): string {
  const { profileName, connections, inactive, failed } = state;
  const totalConfigured = connections.length + inactive.length + failed.length;

  if (totalConfigured === 0) {
    return `mcp: no servers configured in profile "${profileName}".\n\n${howToAddHint(profileName)}`;
  }

  const sections: string[] = [`mcp — profile "${profileName}":`];

  if (connections.length > 0) {
    const lines = connections
      .toSorted((a, b) => a.server.localeCompare(b.server))
      .map((conn) => `  ${conn.server}: ${conn.tools.length} tool(s)`);
    sections.push("", `active (${connections.length}):`, ...lines);
  }

  if (inactive.length > 0) {
    const lines = inactive.map(
      (server) => `  ${server.name}: ${formatInactiveReason(server.reason, profileName)}`,
    );
    sections.push("", `inactive (${inactive.length}):`, ...lines);
  }

  if (failed.length > 0) {
    const lines = failed
      .toSorted((a, b) => a.server.localeCompare(b.server))
      .map((server) => `  ${server.server}: ${server.error}`);
    sections.push("", `failed to start (${failed.length}):`, ...lines);
  }

  sections.push(
    "",
    connections.length === 0
      ? howToAddHint(profileName)
      : "add or remove servers from the /mcp board (a add · d remove)",
  );

  return sections.join("\n");
}

// ── add / remove flows (no hand-edited JSON) ─────────────────────────

/** A server name is a filesystem-safe, tool-prefix-safe token. */
const MCP_NAME_RE = /^[a-zA-Z0-9._-]+$/;

/** Split a shell-style command line into `command` + `args` (whitespace-delimited). */
function stdioConfig(line: string): Record<string, unknown> {
  const parts = line
    .trim()
    .split(/\s+/)
    .filter((part) => part !== "");
  const [command = "", ...args] = parts;
  return args.length > 0 ? { command, args } : { command };
}

/** Write one server into the active profile's `mcp`, preserving every other field. */
function addServerToProfile(cwd: string, name: string, config: Record<string, unknown>): void {
  const profileName = activeProfile(cwd);
  const profile = readProfile(profileName) ?? { name: profileName };
  writeProfile({ ...profile, mcp: { ...profile.mcp, [name]: config } });
}

/** Drop one server from the active profile's `mcp`, preserving every other field. */
function removeServerFromProfile(cwd: string, name: string): void {
  const profileName = activeProfile(cwd);
  const profile = readProfile(profileName);
  if (profile?.mcp === undefined) return;
  const mcp = { ...profile.mcp };
  delete mcp[name];
  writeProfile({ ...profile, mcp });
}

/**
 * The `/mcp` board's `a` action: a form (name → transport → command|url)
 * that writes `profile.mcp` and connects the new server live. Returns whether
 * a server was added; an escape at any step aborts, writing nothing.
 */
async function runAddFlow(
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
  ensureTool: () => void,
  onPrompts: (server: string, prompts: readonly McpPromptDefinition[]) => void,
): Promise<boolean> {
  const existing = new Set(Object.keys(readProfile(activeProfile(ctx.cwd))?.mcp ?? {}));
  const nameStep: FormStep = {
    kind: "input",
    key: "name",
    title: "server name",
    placeholder: "e.g. github",
    validate: (value: string): string | undefined => {
      const name = value.trim();
      if (name === "") return "name required";
      if (!MCP_NAME_RE.test(name)) return "use letters, digits, . _ - only";
      if (existing.has(name)) return `"${name}" already configured`;
      return undefined;
    },
  };
  const transportItems: SelectItem[] = [
    { value: "stdio", label: "stdio", description: "run a local command" },
    { value: "http", label: "http", description: "connect to a remote url" },
  ];
  const theme = getSelectListTheme();
  // The whole add form floats over the transcript as centered surfaces:
  // the name text step through the centered `Input`, the transport as a centered
  // pick, and the detail text step likewise — no step drops to an anchored dialog.
  const nameResult = await runForm(ctx, [nameStep], theme, "centered");
  if (nameResult.aborted) {
    ctx.ui.notify("mcp: add cancelled", "info");
    return false;
  }
  const name = (nameResult.values["name"] ?? "").trim();
  const transport = await pickValue(ctx, transportItems, theme, "centered");
  if (transport === undefined) {
    ctx.ui.notify("mcp: add cancelled", "info");
    return false;
  }
  const detailStep: FormStep =
    transport === "http"
      ? {
          kind: "input",
          key: "url",
          title: "server url",
          placeholder: "https://host/mcp",
          validate: (value: string): string | undefined =>
            /^https?:\/\/\S+$/.test(value.trim()) ? undefined : "must be an http(s) url",
        }
      : {
          kind: "input",
          key: "command",
          title: "command",
          placeholder: "e.g. npx -y @scope/mcp-server",
          validate: (value: string): string | undefined =>
            value.trim() === "" ? "command required" : undefined,
        };
  const second = await runForm(ctx, [detailStep], theme, "centered");
  if (second.aborted) {
    ctx.ui.notify("mcp: add cancelled", "info");
    return false;
  }
  const config =
    transport === "http"
      ? { url: (second.values["url"] ?? "").trim() }
      : stdioConfig(second.values["command"] ?? "");
  addServerToProfile(ctx.cwd, name, config);
  await reconnectOne(ctx, deps, state, ensureTool, onPrompts, name);
  ctx.ui.notify(`mcp: added ${name}`, "info");
  return true;
}

/**
 * The `/mcp` board's `d` action: confirm, then drop the hovered server from
 * `profile.mcp` and from the live state (closing its client). Its tools vanish
 * from op:list/op:call immediately; only the one `mcp` tool itself lingers
 * until a reload — Pi exposes no unregister seam.
 */
async function runRemoveFlow(ctx: ExtensionContext, state: McpState, name: string): Promise<void> {
  const confirmed = await ctx.ui.confirm(
    "remove mcp server",
    `remove "${name}" from profile "${activeProfile(ctx.cwd)}"?`,
  );
  if (!confirmed) {
    ctx.ui.notify("mcp: remove cancelled", "info");
    return;
  }
  removeServerFromProfile(ctx.cwd, name);
  state.connections.find((conn) => conn.server === name)?.client.close();
  state.connections = state.connections.filter((conn) => conn.server !== name);
  state.failed = state.failed.filter((server) => server.server !== name);
  state.inactive = state.inactive.filter((server) => server.name !== name);
  ctx.ui.notify(`mcp: removed ${name}`, "info");
}

/**
 * Wire the extension against injected deps. Connects on the first
 * `session_start` (when a ctx exists for notifications and cwd resolution),
 * exposes `/mcp`, and closes clients on shutdown.
 */
export function activate(pi: ExtensionAPI, deps: McpDeps): void {
  const state: McpState = {
    profileName: "",
    connections: [],
    inactive: [],
    failed: [],
    deferred: [],
  };
  let started = false;
  // Registered on demand (first spawnable server), at most once — Pi exposes
  // no unregister seam, and the tool reads `state` live, so it stays correct
  // across reconnects, adds, and removals.
  let toolRegistered = false;
  const ensureTool = (): void => {
    if (toolRegistered) return;
    toolRegistered = true;
    registerMcpTool(pi, state);
  };
  const registeredPromptCommands = new Set<string>();
  const onPrompts = (server: string, prompts: readonly McpPromptDefinition[]): void => {
    registerPromptCommands(pi, state, registeredPromptCommands, server, prompts);
  };

  pi.on("session_start", async (_event, ctx): Promise<void> => {
    if (started) return;
    started = true;
    await connectServers(ctx, deps, state, ensureTool, onPrompts);
  });

  // `/mcp` is a board: one row per configured server (active/inactive/failed).
  // Enter reconnects, `a` adds, `d` removes. Headless/non-TUI keeps the
  // flat-text status dump since the add/remove forms need an interactive UI.
  pi.registerCommand("mcp", {
    description: "MCP server board: enter reconnect · a add · d remove · q/esc close",
    handler: async (_args, ctx): Promise<void> => {
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        ctx.ui.notify(renderMcpStatus(state), "info");
        return;
      }
      for (;;) {
        const rows = buildServerRows(state);
        if (rows.length === 0) {
          // Empty state is never a dead-end board — go straight to the add flow.
          const profileName = state.profileName || activeProfile(ctx.cwd);
          ctx.ui.notify(`mcp: no servers in profile "${profileName}" — adding one`, "info");
          if (!(await runAddFlow(ctx, deps, state, ensureTool, onPrompts))) return;
          continue;
        }
        // A centered floating overlay wide enough for the `name · transport ·
        // status` rows and detail pane; `mountBoard` degrades to an anchored
        // mount on a host without centered-overlay support.
        const action = await mountBoard<McpBoardAction | undefined>(
          ctx,
          (done) =>
            createMcpBoard({
              rows,
              fg: boundTheme(ctx.ui.theme).fg,
              listTheme: getSelectListTheme(),
              done,
              framed: true,
            }),
          {
            height: "centered",
            title: `mcp servers · ${state.profileName || activeProfile(ctx.cwd)}`,
            legend: () => [BOARD_HINT],
          },
        );
        if (action === undefined) return;
        if (action.kind === "add") {
          await runAddFlow(ctx, deps, state, ensureTool, onPrompts);
          continue;
        }
        if (action.kind === "remove") {
          await runRemoveFlow(ctx, state, action.name);
          continue;
        }
        await reconnectOne(ctx, deps, state, ensureTool, onPrompts, action.name);
      }
    },
  });

  pi.on("session_shutdown", (): void => {
    for (const conn of state.connections) conn.client.close();
    state.connections = [];
    state.inactive = [];
    state.failed = [];
    state.deferred = [];
    state.profileName = "";
    started = false;
  });
}

export default function (pi: ExtensionAPI): void {
  activate(pi, { spawn: spawnStdioTransport, spawnHttp: createHttpTransport });
}
