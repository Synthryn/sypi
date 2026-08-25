import { asArray, asNumber, asRecord, asString, get, stringArray } from "./json.ts";
import {
  AtlassianError,
  AtlassianHttpError,
  MCP_ENDPOINT,
  readAuth,
  refreshStored,
  type AccessibleSite,
  type HttpDeps,
} from "./state.ts";

// ---------------------------------------------------------------------------
// MCP requester (streamable-http): initialize → tools/call, refresh on 401
// ---------------------------------------------------------------------------

/** MCP protocol revision advertised during `initialize` (streamable-http era). */
export const MCP_PROTOCOL_VERSION = "2025-03-26";

/**
 * Hard per-request cap (ms) for one MCP RPC: spans the initial POST and any
 * SSE read that follows, so a server that never sends the matching response
 * can never stall the turn; on expiry the request is aborted and rejects.
 */
export const MCP_TIMEOUT_MS = 15_000;

interface McpSession {
  nextId: number;
  sessionId?: string;
  initialized: boolean;
}

function newSession(): McpSession {
  return { nextId: 1, initialized: false };
}

/** One cached MCP session per deps object (tests get a fresh one per setup). */
const mcpSessions = new WeakMap<HttpDeps, McpSession>();

function sessionFor(deps: HttpDeps): McpSession {
  let session = mcpSessions.get(deps);
  if (session === undefined) {
    session = newSession();
    mcpSessions.set(deps, session);
  }
  return session;
}

/** Parse the `data:` payloads out of an SSE body (one JSON-RPC message each). */
function sseEvents(body: string): string[] {
  const events: string[] = [];
  let data: string[] = [];
  const flush = (): void => {
    if (data.length > 0) {
      events.push(data.join("\n"));
      data = [];
    }
  };
  for (const raw of body.split(/\r?\n/)) {
    if (raw === "") {
      flush();
      continue;
    }
    if (raw.startsWith("data:")) data.push(raw.slice(5).replace(/^ /, ""));
  }
  flush();
  return events;
}

export function parseJsonLoose(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function noResponse(): AtlassianError {
  return new AtlassianError("Atlassian MCP endpoint returned no response to the request");
}

/**
 * The response matching `id`, unwrapped: throws on a JSON-RPC `error`, yields
 * `{ value }` on a `result`, undefined when `message` is some other frame.
 */
function matchResponse(message: unknown, id: number): { value: unknown } | undefined {
  const record = asRecord(message);
  if (record === undefined || record["id"] !== id) return undefined;
  const error = asRecord(record["error"]);
  if (error !== undefined) {
    const code = asNumber(error["code"]) ?? 0;
    const detail = asString(error["message"]) ?? "unknown error";
    throw new AtlassianError(`Atlassian MCP error ${code}: ${detail}`);
  }
  return { value: record["result"] };
}

/**
 * POST one JSON-RPC message to the MCP endpoint and return the matching
 * `result`. Handles both a plain-JSON response and an SSE stream, returning
 * as soon as the matching response arrives.
 */
async function mcpRpcRequest(
  deps: HttpDeps,
  session: McpSession,
  access: string,
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${access}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (session.sessionId !== undefined) headers["Mcp-Session-Id"] = session.sessionId;
  const response = await deps.fetchImpl(MCP_ENDPOINT, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal,
  });
  const issued = response.headers.get("mcp-session-id");
  if (issued !== null && issued !== "") session.sessionId = issued;
  if (!response.ok) throw new AtlassianHttpError(response.status);
  const id = payload["id"];
  if (typeof id !== "number") return undefined; // notification: 202, no body
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    const matched = matchResponse(parseJsonLoose(await response.text()), id);
    if (matched === undefined) throw noResponse();
    return matched.value;
  }
  const scanEvents = (block: string): { value: unknown } | undefined => {
    for (const event of sseEvents(block)) {
      const matched = matchResponse(parseJsonLoose(event), id);
      if (matched !== undefined) return matched;
    }
    return undefined;
  };
  const body = response.body;
  if (body === null) {
    const matched = scanEvents(await response.text());
    if (matched === undefined) throw noResponse();
    return matched.value;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const boundary = /\r?\n\r?\n/.exec(buffer);
        if (boundary === null) break;
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const matched = scanEvents(`${block}\n`);
        if (matched !== undefined) return matched.value;
      }
    }
    buffer += decoder.decode();
    const matched = scanEvents(buffer);
    if (matched !== undefined) return matched.value;
  } finally {
    // Early return / error: abandon whatever is left of the stream.
    await reader.cancel().catch(() => undefined);
  }
  throw noResponse();
}

/**
 * {@link mcpRpcRequest} under a hard {@link MCP_TIMEOUT_MS} cap. The shared
 * `AbortSignal` tears down the in-flight fetch/stream on expiry, and the race
 * rejects even if the transport ignores the signal.
 */
async function mcpRpc(
  deps: HttpDeps,
  session: McpSession,
  access: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new AtlassianError(`Atlassian MCP request timed out after ${MCP_TIMEOUT_MS / 1000}s`));
    }, MCP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      mcpRpcRequest(deps, session, access, payload, controller.signal),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function mcpInitialize(deps: HttpDeps, session: McpSession, access: string): Promise<void> {
  const id = session.nextId;
  session.nextId += 1;
  await mcpRpc(deps, session, access, {
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "sypi-atlassian", version: "0.1.0" },
    },
  });
  await mcpRpc(deps, session, access, { jsonrpc: "2.0", method: "notifications/initialized" });
  session.initialized = true;
}

/** `tools/call` on an initialized session; returns the joined text content. */
async function mcpCallToolRaw(
  deps: HttpDeps,
  session: McpSession,
  access: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  if (!session.initialized) await mcpInitialize(deps, session, access);
  const id = session.nextId;
  session.nextId += 1;
  const result = await mcpRpc(deps, session, access, {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const record = asRecord(result);
  const blocks = asArray(record?.["content"]) ?? [];
  const text = blocks
    .map((block) => asString(get(block, "text")))
    .filter((part): part is string => part !== undefined)
    .join("\n");
  if (record?.["isError"] === true) {
    throw new AtlassianError(
      `Atlassian ${name} failed: ${clip(text, 400) !== "" ? clip(text, 400) : "unknown error"}`,
    );
  }
  return text;
}

/**
 * Call one Atlassian MCP tool with the stored auth: proactive refresh when
 * expiring, `cloudId` injected into every call, and a single refresh + retry
 * on 401 with a fresh MCP session.
 */
export async function mcpCallTool(
  deps: HttpDeps,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  let auth = readAuth();
  if (auth === undefined) {
    throw new AtlassianError("Atlassian: not logged in — run /atlassian");
  }
  const expiringSoon = auth.expires !== undefined && auth.expires - deps.now() < 60_000;
  if (expiringSoon) auth = await refreshStored(deps, auth);
  const withCloud = { cloudId: auth.cloudId, ...args };
  try {
    return await mcpCallToolRaw(deps, sessionFor(deps), auth.access, name, withCloud);
  } catch (error) {
    if (!(error instanceof AtlassianHttpError) || error.status !== 401) throw error;
    auth = await refreshStored(deps, auth);
    mcpSessions.set(deps, newSession());
    return await mcpCallToolRaw(deps, sessionFor(deps), auth.access, name, withCloud);
  }
}

/** One tool as the live MCP server declares it (`tools/list` inputSchema). */
export interface McpToolSchema {
  name: string;
  description: string;
  required: readonly string[];
  /** Each arg with its JSON-Schema type, so call sites match the exact shape. */
  properties: ReadonlyArray<{ name: string; type: string }>;
}

/** JSON-Schema `type` of a property, coping with arrays/enums/unions. */
function schemaType(prop: unknown): string {
  const type = get(prop, "type");
  if (typeof type === "string") {
    if (type === "array") return `array<${schemaType(get(prop, "items"))}>`;
    return type;
  }
  if (asArray(type) !== undefined) return stringArray(type)?.join("|") ?? "any";
  if (asArray(get(prop, "enum")) !== undefined) return "enum";
  if (asArray(get(prop, "anyOf")) !== undefined || asArray(get(prop, "oneOf")) !== undefined) {
    return "union";
  }
  return "any";
}

async function mcpListToolsRaw(
  deps: HttpDeps,
  session: McpSession,
  access: string,
): Promise<McpToolSchema[]> {
  if (!session.initialized) await mcpInitialize(deps, session, access);
  const id = session.nextId;
  session.nextId += 1;
  const result = await mcpRpc(deps, session, access, {
    jsonrpc: "2.0",
    id,
    method: "tools/list",
    params: {},
  });
  const tools = asArray(get(result, "tools")) ?? [];
  return tools.map((tool) => {
    const schema = get(tool, "inputSchema");
    const required = (asArray(get(schema, "required")) ?? [])
      .map((entry) => asString(entry))
      .filter((entry): entry is string => entry !== undefined);
    const propsRecord = asRecord(get(schema, "properties")) ?? {};
    return {
      name: asString(get(tool, "name")) ?? "?",
      description: asString(get(tool, "description")) ?? "",
      required,
      properties: Object.entries(propsRecord).map(([name, prop]) => ({
        name,
        type: schemaType(prop),
      })),
    };
  });
}

/**
 * The live tool catalogue from the MCP server (`tools/list`): the authoritative
 * arg schemas, so tool calls are built from ground truth rather than guessed.
 */
export async function mcpListTools(deps: HttpDeps): Promise<McpToolSchema[]> {
  let auth = readAuth();
  if (auth === undefined) {
    throw new AtlassianError("Atlassian: not logged in — run /atlassian");
  }
  const expiringSoon = auth.expires !== undefined && auth.expires - deps.now() < 60_000;
  if (expiringSoon) auth = await refreshStored(deps, auth);
  try {
    return await mcpListToolsRaw(deps, sessionFor(deps), auth.access);
  } catch (error) {
    if (!(error instanceof AtlassianHttpError) || error.status !== 401) throw error;
    auth = await refreshStored(deps, auth);
    mcpSessions.set(deps, newSession());
    return await mcpListToolsRaw(deps, sessionFor(deps), auth.access);
  }
}

/** Human-readable dump of the tool catalogue: name + required + all args. */
export function renderToolSchemas(tools: readonly McpToolSchema[]): string {
  if (tools.length === 0) return "Atlassian MCP returned no tools";
  const lines = tools
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((tool) => {
      const reqProps = tool.required.map(
        (name) => `${name}:${tool.properties.find((p) => p.name === name)?.type ?? "any"}`,
      );
      const req = reqProps.length > 0 ? reqProps.join(", ") : "(none)";
      const opt = tool.properties
        .filter((prop) => !tool.required.includes(prop.name))
        .map((prop) => `${prop.name}:${prop.type}`);
      const optPart = opt.length > 0 ? `\n    optional: ${opt.join(", ")}` : "";
      return `• ${tool.name}\n    required: ${req}${optPart}`;
    });
  return [`${tools.length} Atlassian MCP tools:`, ...lines].join("\n");
}

/**
 * Post-login site listing over MCP (`getAccessibleAtlassianResources`): the
 * cloudId comes from the MCP server itself, never from a classic-REST lookup
 * the MCP-audience token cannot reach.
 */
export async function fetchAccessibleSitesViaMcp(
  deps: HttpDeps,
  access: string,
): Promise<AccessibleSite[]> {
  const text = await mcpCallToolRaw(
    deps,
    newSession(),
    access,
    "getAccessibleAtlassianResources",
    {},
  );
  const body = parseJsonLoose(text);
  const items = asArray(body) ?? asArray(get(body, "results"));
  if (items === undefined) {
    throw new AtlassianError(
      `could not list accessible Atlassian sites via MCP: ${clip(text, 200)}`,
    );
  }
  const sites: AccessibleSite[] = [];
  for (const item of items) {
    const id = asString(get(item, "id"));
    const url = asString(get(item, "url"));
    if (id === undefined || url === undefined) continue;
    sites.push({ id, url, name: asString(get(item, "name")) ?? url });
  }
  return sites;
}
