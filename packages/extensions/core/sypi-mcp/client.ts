/**
 * sypi-mcp/client — sypi's MCP client, built on the official
 * `@modelcontextprotocol/sdk` `Client` and its stdio / streamable-http
 * transports (the same package the repo's own MCP *server* already speaks).
 *
 * The SDK owns everything that is protocol: JSON-RPC framing, the `initialize`
 * handshake, version negotiation across every revision it supports,
 * cancellation, per-request timeouts, and connection-closed semantics. What
 * stays here is the part that is sypi policy rather than protocol:
 *
 * - env scoping for spawned servers (`./spawn-env.ts`), handed over as the
 *   child's ENTIRE environment so a server sees only what its config granted;
 * - the RFC 8707 audience-bound bearer (`./audience.ts`), injected fresh per
 *   request through a wrapped `fetch`;
 * - lenient result reading: every call is parsed with the SDK's permissive
 *   `ResultSchema` and narrowed by the extractors below, so one malformed entry
 *   costs that entry instead of the whole server. That is also what keeps
 *   `outputSchema` drift a warning (`./validate.ts`) rather than the hard
 *   rejection `Client.callTool` raises;
 * - `-32601 MethodNotFound` tolerance on the optional list endpoints.
 *
 * Transports stay injectable — `McpTransport` IS the SDK's `Transport` — so the
 * whole flow tests against an in-memory server with no subprocess.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  DEFAULT_INHERITED_ENV_VARS,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { FetchLike, Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  ErrorCode,
  LATEST_PROTOCOL_VERSION,
  McpError,
  ResultSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/sdk/types.js";
import { bearerForResource } from "./audience.ts";
import type { BoundToken } from "./audience.ts";
import { resolveSpawnEnv, type SpawnConfig } from "./spawn-env.ts";

export { McpError, resolveSpawnEnv, SUPPORTED_PROTOCOL_VERSIONS, type SpawnConfig };

/** MCP protocol revision this client advertises during `initialize`. */
export const PROTOCOL_VERSION = LATEST_PROTOCOL_VERSION;

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * Transport seam: one connection to one MCP server. This is the SDK's own
 * `Transport` contract, so production hands over an SDK transport and tests
 * hand over an in-memory fake with the same shape.
 */
export type McpTransport = Transport;

/** One tool as reported by an MCP server's `tools/list`. */
export interface McpToolDefinition {
  name: string;
  description?: string;
  /** JSON Schema for the tool's arguments (surfaced to the model verbatim). */
  inputSchema?: unknown;
  /** JSON Schema the server declares its structured output conforms to. */
  outputSchema?: unknown;
}

/** A single content block returned by `tools/call`. */
export interface McpContentBlock {
  type: string;
  text?: string;
  [key: string]: unknown;
}

/** Result of an MCP `tools/call`. */
export interface McpToolCallResult {
  content: McpContentBlock[];
  isError: boolean;
  /** The server's structured output, validated against `outputSchema`. */
  structuredContent?: unknown;
}

/** A prompt advertised by an MCP server. */
export interface McpPromptDefinition {
  name: string;
  description?: string;
  arguments: Array<{ name: string; description?: string; required: boolean }>;
}

/** A resource advertised by an MCP server. */
export interface McpResourceDefinition {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

/** A resource-template advertised by an MCP server. */
export interface McpResourceTemplateDefinition {
  uriTemplate: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpPromptResult {
  description?: string;
  messages: Array<{ role: string; content: unknown }>;
}

export interface McpResourceReadResult {
  contents: unknown[];
}

export interface McpClientOptions {
  clientName?: string;
  clientVersion?: string;
  timeoutMs?: number;
  /**
   * Called once when the connection drops without this client having asked —
   * the server exited, its transport died. A `close()` this client initiated is
   * not a disconnect and never fires it.
   */
  onDisconnect?: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * User-facing text for a failure from the client or one of its transports. The
 * SDK words an HTTP failure `Streamable HTTP error: Error POSTing to endpoint:
 * <body>`; the `/mcp` board and `op:list` have always named the status instead,
 * so that copy is preserved (the body can be a whole error page).
 */
export function describeMcpError(error: unknown): string {
  if (error instanceof StreamableHTTPError && error.code !== undefined && error.code > 0) {
    return `MCP HTTP ${error.code}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * `McpError.code` is a plain `number` by design — it carries whatever the peer
 * put on the wire, including server-defined codes outside `ErrorCode`. `Number`
 * widens the enum member to match, keeping the SDK as the single source of truth
 * for the value while making the comparison the numeric one it always was. It
 * has to be a runtime conversion rather than a type annotation: the committed
 * `.js` is linted too, and an annotation erases on the way out.
 */
const METHOD_NOT_FOUND = Number(ErrorCode.MethodNotFound);

function isMethodNotFound(error: unknown): boolean {
  return error instanceof McpError && error.code === METHOD_NOT_FOUND;
}

function extractTools(result: unknown): McpToolDefinition[] {
  if (!isRecord(result) || !Array.isArray(result["tools"])) return [];
  const tools: McpToolDefinition[] = [];
  for (const entry of result["tools"]) {
    if (!isRecord(entry)) continue;
    const name = entry["name"];
    if (typeof name !== "string" || name === "") continue;
    const tool: McpToolDefinition = { name };
    if (typeof entry["description"] === "string") tool.description = entry["description"];
    if (entry["inputSchema"] !== undefined) tool.inputSchema = entry["inputSchema"];
    if (entry["outputSchema"] !== undefined) tool.outputSchema = entry["outputSchema"];
    tools.push(tool);
  }
  return tools;
}

function extractPrompts(result: unknown): McpPromptDefinition[] {
  if (!isRecord(result) || !Array.isArray(result["prompts"])) return [];
  const prompts: McpPromptDefinition[] = [];
  for (const entry of result["prompts"]) {
    if (!isRecord(entry) || typeof entry["name"] !== "string" || entry["name"] === "") continue;
    const args: McpPromptDefinition["arguments"] = [];
    if (Array.isArray(entry["arguments"])) {
      for (const argument of entry["arguments"]) {
        if (!isRecord(argument) || typeof argument["name"] !== "string" || argument["name"] === "")
          continue;
        args.push({
          name: argument["name"],
          ...(typeof argument["description"] === "string"
            ? { description: argument["description"] }
            : {}),
          required: argument["required"] === true,
        });
      }
    }
    prompts.push({
      name: entry["name"],
      ...(typeof entry["description"] === "string" ? { description: entry["description"] } : {}),
      arguments: args,
    });
  }
  return prompts;
}

function extractResources(result: unknown): McpResourceDefinition[] {
  if (!isRecord(result) || !Array.isArray(result["resources"])) return [];
  const resources: McpResourceDefinition[] = [];
  for (const entry of result["resources"]) {
    if (!isRecord(entry) || typeof entry["uri"] !== "string" || typeof entry["name"] !== "string")
      continue;
    resources.push({
      uri: entry["uri"],
      name: entry["name"],
      ...(typeof entry["description"] === "string" ? { description: entry["description"] } : {}),
      ...(typeof entry["mimeType"] === "string" ? { mimeType: entry["mimeType"] } : {}),
    });
  }
  return resources;
}

function extractResourceTemplates(result: unknown): McpResourceTemplateDefinition[] {
  if (!isRecord(result) || !Array.isArray(result["resourceTemplates"])) return [];
  const templates: McpResourceTemplateDefinition[] = [];
  for (const entry of result["resourceTemplates"]) {
    if (
      !isRecord(entry) ||
      typeof entry["uriTemplate"] !== "string" ||
      typeof entry["name"] !== "string"
    )
      continue;
    templates.push({
      uriTemplate: entry["uriTemplate"],
      name: entry["name"],
      ...(typeof entry["description"] === "string" ? { description: entry["description"] } : {}),
      ...(typeof entry["mimeType"] === "string" ? { mimeType: entry["mimeType"] } : {}),
    });
  }
  return templates;
}

function extractPrompt(result: unknown): McpPromptResult {
  if (!isRecord(result) || !Array.isArray(result["messages"])) return { messages: [] };
  const messages: McpPromptResult["messages"] = [];
  for (const message of result["messages"]) {
    if (
      !isRecord(message) ||
      typeof message["role"] !== "string" ||
      message["content"] === undefined
    )
      continue;
    messages.push({ role: message["role"], content: message["content"] });
  }
  return {
    ...(typeof result["description"] === "string" ? { description: result["description"] } : {}),
    messages,
  };
}

function extractResourceRead(result: unknown): McpResourceReadResult {
  if (!isRecord(result) || !Array.isArray(result["contents"])) return { contents: [] };
  return { contents: result["contents"] };
}

function extractCallResult(result: unknown): McpToolCallResult {
  const blocks: McpContentBlock[] = [];
  let isError = false;
  let structuredContent: unknown;
  if (isRecord(result)) {
    if (result["isError"] === true) isError = true;
    const content = result["content"];
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!isRecord(block) || typeof block["type"] !== "string") continue;
        blocks.push(block as McpContentBlock);
      }
    }
    structuredContent = result["structuredContent"];
  }
  const out: McpToolCallResult = { content: blocks, isError };
  if (structuredContent !== undefined) out.structuredContent = structuredContent;
  return out;
}

export class McpClient {
  private readonly client: Client;
  private readonly transport: McpTransport;
  private readonly requestOptions: RequestOptions;
  private readonly onDisconnect: (() => void) | undefined;
  private serverCapabilities: Record<string, unknown> = {};
  private closed = false;

  constructor(transport: McpTransport, options?: McpClientOptions) {
    this.transport = transport;
    this.requestOptions = { timeout: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS };
    this.onDisconnect = options?.onDisconnect;
    this.client = new Client(
      {
        name: options?.clientName ?? "sypi-mcp",
        version: options?.clientVersion ?? "0.1.0",
      },
      { capabilities: {} },
    );
    // Out-of-band transport errors — a diagnostic line leaked onto a server's
    // stdout, a stream that errors after the peer is gone — are not fatal: the
    // SDK skips the frame and keeps reading. Swallow them rather than letting
    // them surface; a genuinely dead server still rejects through onclose.
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the SDK's Protocol exposes onerror as a plain property, not an EventTarget
    this.client.onerror = (): void => {};
    // A transport that closes with no `close()` behind it is a server that
    // died. Mark the client spent so later calls fail fast instead of hanging
    // on a gone peer, and tell the owner, which is still holding a connection
    // whose tools can never run again. The SDK fires this before it rejects
    // the in-flight requests, so a caller awaiting one still sees its error.
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the SDK's Protocol exposes onclose as a plain property, not an EventTarget
    this.client.onclose = (): void => {
      if (this.closed) return;
      this.closed = true;
      this.onDisconnect?.();
    };
  }

  /** Connect the transport and run the `initialize` handshake. */
  async initialize(): Promise<void> {
    await this.client.connect(this.transport, this.requestOptions);
    const capabilities = this.client.getServerCapabilities();
    this.serverCapabilities = isRecord(capabilities) ? capabilities : {};
  }

  get supportsTools(): boolean {
    return isRecord(this.serverCapabilities["tools"]);
  }

  get supportsPrompts(): boolean {
    return isRecord(this.serverCapabilities["prompts"]);
  }

  get supportsResources(): boolean {
    return isRecord(this.serverCapabilities["resources"]);
  }

  async listTools(): Promise<McpToolDefinition[]> {
    return extractTools(await this.call("tools/list", {}));
  }

  async listPrompts(): Promise<McpPromptDefinition[]> {
    try {
      return extractPrompts(await this.call("prompts/list", {}));
    } catch (error) {
      if (isMethodNotFound(error)) return [];
      throw error;
    }
  }

  async getPrompt(name: string, args: Record<string, string>): Promise<McpPromptResult> {
    return extractPrompt(await this.call("prompts/get", { name, arguments: args }));
  }

  async listResources(): Promise<McpResourceDefinition[]> {
    try {
      return extractResources(await this.call("resources/list", {}));
    } catch (error) {
      if (isMethodNotFound(error)) return [];
      throw error;
    }
  }

  async listResourceTemplates(): Promise<McpResourceTemplateDefinition[]> {
    try {
      return extractResourceTemplates(await this.call("resources/templates/list", {}));
    } catch (error) {
      if (isMethodNotFound(error)) return [];
      throw error;
    }
  }

  async readResource(uri: string): Promise<McpResourceReadResult> {
    return extractResourceRead(await this.call("resources/read", { uri }));
  }

  async callTool(name: string, args: unknown): Promise<McpToolCallResult> {
    return extractCallResult(await this.call("tools/call", { name, arguments: args ?? {} }));
  }

  /** Reject all in-flight requests and terminate the transport. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    // The SDK's close is async (stdio drains and reaps the child). Every caller
    // is a synchronous teardown path, so fire and forget — a transport that is
    // already gone must not surface as an unhandled rejection.
    void this.client.close().catch(() => {});
  }

  /**
   * One request, read with the SDK's permissive `ResultSchema` rather than the
   * per-method schema. The extractors above own the narrowing, which is what
   * keeps a server that ships one malformed tool entry usable.
   */
  private async call(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.closed) throw new Error("MCP client closed");
    return this.client.request({ method, params }, ResultSchema, this.requestOptions);
  }
}

/**
 * The env a stdio server child receives: exactly what `spawn-env` resolved.
 * The SDK merges its own default inherited vars UNDERNEATH whatever is passed,
 * which would widen the grant past what `resolveSpawnEnv` decided (on Windows
 * its default list reaches vars sypi's safe set deliberately omits), so every
 * default key that was not granted is pinned to `undefined` — a value
 * `child_process.spawn` drops instead of exporting.
 */
function childEnv(config: SpawnConfig): Record<string, string> {
  const env: Record<string, string | undefined> = {};
  for (const name of DEFAULT_INHERITED_ENV_VARS) env[name] = undefined;
  for (const [name, value] of Object.entries(resolveSpawnEnv(config))) {
    if (value !== undefined) env[name] = value;
  }
  return env as Record<string, string>;
}

/**
 * Production transport: spawn an MCP server subprocess and speak JSON-RPC over
 * its stdin/stdout. A spawn failure rejects `start()`, so the client rejects
 * its pending handshake instead of hanging.
 *
 * `stderr: "ignore"` because sypi owns the terminal: the SDK's default
 * (`inherit`) would let an arbitrary third-party server write over the TUI,
 * and piping without a reader lets a chatty server backpressure itself to a
 * halt on a full pipe.
 */
export function spawnStdioTransport(config: SpawnConfig): McpTransport {
  return new StdioClientTransport({
    command: config.command,
    args: config.args,
    env: childEnv(config),
    stderr: "ignore",
  });
}

/** Config for the MCP streamable-http transport (a remote server over HTTP). */
export interface HttpTransportConfig {
  /** The MCP endpoint every JSON-RPC frame is POSTed to. */
  url: string;
  /**
   * Read afresh for every request so a token rotated mid-session is picked up.
   * Omit for an unauthenticated server. Never logged by this transport. This is
   * the UNBOUND path: the token is presented as-is. Prefer `getBoundToken` for an
   * audience-checked bearer.
   */
  getToken?: () => string | undefined;
  /**
   * Audience-bound bearer source (RFC 8707). When provided, it takes
   * precedence over `getToken` and is enforced against `resource`: the token is
   * presented only when its audience matches this server's resource, so a token
   * minted for another server is withheld (confused-deputy defense). Read afresh
   * per request (rotation-safe); never logged.
   */
  getBoundToken?: () => BoundToken | undefined;
  /**
   * This server's RFC 8707 resource indicator, used to audience-check a bound
   * token. Defaults to `url` when omitted.
   *
   * When wiring the HTTP transport with `getBoundToken`, SET THIS to the token's
   * ACTUAL audience. A grant's audience is typically the bare ORIGIN
   * (`https://host`), whereas `url` is the path-bearing MCP endpoint
   * (`https://host/mcp`); the audience check is path-preserving (see
   * `canonicalResource`), so leaving `resource` at its `url` default would fail
   * the check for an origin-audienced token and WITHHOLD the bearer — a 401,
   * never a leak. That path-preserving default is intentionally strict: it errs
   * toward withholding, so pass the exact audience the grant was issued for.
   * Dormant today — prod wires MCP over stdio, not this HTTP path.
   */
  resource?: string;
  fetchImpl?: typeof fetch;
  /** Extra static headers merged into every request (rarely needed). */
  headers?: Record<string, string>;
}

/** The `Authorization` value for one request, or undefined to send none. */
function authorization(config: HttpTransportConfig): string | undefined {
  // Prefer an audience-bound bearer (RFC 8707). A configured `getBoundToken`
  // fully owns auth, with no fallback to unbound `getToken` on a mismatch
  // (the binding would be pointless); without it, the legacy path stands.
  if (config.getBoundToken !== undefined) {
    // The `?? config.url` fallback is path-preserving and thus strict: an
    // origin-audienced token is withheld (401) unless `resource` is set to the
    // token's real audience. Fail-closed by design — see the `resource` field.
    return bearerForResource(config.getBoundToken(), config.resource ?? config.url);
  }
  const token = config.getToken?.();
  return token === undefined || token === "" ? undefined : `Bearer ${token}`;
}

/**
 * MCP streamable-http transport: the SDK's, wrapped so the bearer is resolved
 * fresh for every request (POST, the standalone SSE GET, and session DELETE)
 * rather than frozen into static headers at construction — that is what makes a
 * rotated token, and the audience check above, work at all.
 */
export function createHttpTransport(config: HttpTransportConfig): McpTransport {
  const baseFetch = config.fetchImpl ?? fetch;
  const authedFetch: FetchLike = async (url, init) => {
    const headers = new Headers(init?.headers);
    const auth = authorization(config);
    if (auth !== undefined) headers.set("Authorization", auth);
    return baseFetch(url, { ...init, headers });
  };
  const transport = new StreamableHTTPClientTransport(new URL(config.url), {
    fetch: authedFetch,
    ...(config.headers !== undefined ? { requestInit: { headers: config.headers } } : {}),
  });
  // The SDK's transport declares `sessionId: string | undefined` where its own
  // `Transport` interface has that property optional. Under sypi's
  // `exactOptionalPropertyTypes` the two stop being assignable, even though the
  // SDK hands this very object to `Client.connect`. The gap is the compiler
  // setting, not the shape.
  return transport as McpTransport;
}
