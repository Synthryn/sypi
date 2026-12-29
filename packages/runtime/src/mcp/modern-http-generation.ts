import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";
import { freezeMetadata } from "./catalogue-validation.ts";
import { captureModernToolHeaders } from "./modern-http-headers.ts";
import { createStatelessHttpTransport } from "./streamable-http-transport.ts";
import type { McpClientHandlers } from "./client-requests.ts";
import { STDIO_REQUEST_PREFIX, type SharedMcpStdio } from "./modern-stdio.ts";
import { type StatelessHttpTransportOptions } from "./http-transport-shared.ts";
import { isControlObject } from "../../../protocol/src/value-guards.ts";

/** Thrown when a stdio probe shows an older server, which is then started with `initialize`. */
export class McpLegacyServerError extends Error {}

type ModernTransportTools = NonNullable<StatelessHttpTransportOptions["tools"]>;

export type ModernHttpGenerationOptions = {
  readonly protocolVersion: "2026-07-28";
  readonly clientInfo: ControlObject;
  /** What the client offers this server and how it answers what the server asks for. */
  readonly client?: McpClientHandlers;
} & (
  | Omit<StatelessHttpTransportOptions, "protocolVersion" | "tools">
  | {
      readonly signal: AbortSignal;
      readonly isCurrentAuthority: () => boolean;
      readonly stdio: SharedMcpStdio;
      /** How long `server/discover` may go unanswered before the server counts as older; 0 never does. */
      readonly probeMs: number;
    }
);

export interface ModernHttpGeneration {
  readonly protocolVersion: "2026-07-28";
  readonly clientInfo: ControlObject;
  readonly capabilities: ControlObject;
  readonly client?: McpClientHandlers;
  /** Self-reported display data, not identity or authority. */
  readonly serverInfo?: ControlObject;
  /** What the server said about using it, as sent. */
  readonly instructions?: string;
  readonly toolsSupported: boolean;
  readonly tools: readonly ControlObject[];
  readonly excludedTools: readonly string[];
  readonly modernToolSchemas: ControlObject;
  createTransport(authorizeInvocation?: () => boolean): CurrentMcpTransport;
}

function implementationInfo(value: ControlValue | undefined): value is ControlObject {
  return (
    isControlObject(value) &&
    typeof value["name"] === "string" &&
    value["name"].length > 0 &&
    value["name"].length <= 128 &&
    typeof value["version"] === "string" &&
    value["version"].length > 0 &&
    value["version"].length <= 128
  );
}

/** A modern server that refuses our version says so; anything else it refuses with is an older one. */
function legacyOrModern(data: ControlValue | undefined): Error {
  const supported = isControlObject(data) ? data["supported"] : undefined;
  return Array.isArray(supported) &&
    !supported.some((version) => typeof version === "string" && version < "2026")
    ? new Error("MCP server does not support protocol 2026-07-28")
    : new McpLegacyServerError("MCP server does not answer server/discover");
}

export async function prepareModernHttpGeneration(
  input: ModernHttpGenerationOptions,
): Promise<ModernHttpGeneration> {
  if (input.protocolVersion !== "2026-07-28")
    throw new TypeError("Modern MCP discovery requires explicit 2026 selection");
  // Round-trip through the strict codec before retaining caller-owned JSON inputs.
  const captured = parseRpcEnvelope(
    encodeRpcRequest("server/discover", 0, { clientInfo: input.clientInfo }),
  );
  if (
    captured.kind !== "request" ||
    !isControlObject(captured.params) ||
    !implementationInfo(captured.params["clientInfo"])
  ) {
    throw new TypeError("Modern MCP discovery requires client name and version");
  }
  const clientInfo = captured.params["clientInfo"];
  freezeMetadata(clientInfo);
  const stdio = "stdio" in input ? input.stdio : undefined;
  const probeMs = "stdio" in input ? input.probeMs : 0;
  const http =
    "stdio" in input
      ? undefined
      : Object.freeze({
          protocolVersion: input.protocolVersion,
          endpoint: input.endpoint,
          fetch: input.fetch,
          ...(input.authentication
            ? { authentication: Object.freeze({ ...input.authentication }) }
            : {}),
          signal: input.signal,
          isCurrentAuthority: input.isCurrentAuthority,
          limits: Object.freeze({ ...input.limits }),
        } satisfies StatelessHttpTransportOptions);
  const { signal, isCurrentAuthority, protocolVersion, client } = input;
  const clientCapabilities = client?.capabilities ?? {};
  const open = (tools?: ModernTransportTools, authorize?: () => boolean): CurrentMcpTransport => {
    if (stdio) return stdio.channel(authorize);
    if (!http) throw new Error("Modern MCP has no transport");
    return createStatelessHttpTransport({
      ...http,
      ...(tools ? { tools } : {}),
      ...(authorize ? { authorizeSubmission: authorize } : {}),
    });
  };
  const assertCurrent = () => {
    if (signal.aborted)
      throw signal.reason instanceof Error
        ? signal.reason
        : new Error("Modern MCP generation aborted");
    let current = false;
    try {
      current = isCurrentAuthority();
    } catch {
      /* A broken authority predicate grants nothing. */
    }
    if (!current) throw new Error("Modern MCP generation authority is no longer current");
  };
  assertCurrent();
  const bootstrap = open();
  let nextId = 1;
  const request = async (
    method: "server/discover" | "tools/list",
    cursor?: string,
  ): Promise<ControlObject> => {
    assertCurrent();
    const id = stdio ? `${STDIO_REQUEST_PREFIX}${nextId++}` : nextId++;
    const params: ControlObject = {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": protocolVersion,
        "io.modelcontextprotocol/clientInfo": clientInfo,
        "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
      },
      ...(cursor === undefined ? {} : { cursor }),
    };
    let probing: NodeJS.Timeout | undefined;
    let unanswered = false;
    if (probeMs > 0 && method === "server/discover")
      probing = setTimeout(() => {
        unanswered = true;
        bootstrap.close();
      }, probeMs);
    const stop = () => bootstrap.close();
    signal.addEventListener("abort", stop, { once: true });
    try {
      await bootstrap.send(encodeRpcRequest(method, id, params));
      assertCurrent();
      while (true) {
        const frame = await bootstrap.receive();
        assertCurrent();
        const response = parseRpcEnvelope(frame);
        if (response.kind === "notification") continue;
        if (
          stdio &&
          method === "server/discover" &&
          response.kind === "response" &&
          "error" in response
        )
          throw legacyOrModern(response.error.data);
        if (
          response.kind !== "response" ||
          response.id !== id ||
          !("result" in response) ||
          !isControlObject(response.result) ||
          (response.result["resultType"] !== undefined &&
            response.result["resultType"] !== "complete")
        ) {
          throw new TypeError("Modern MCP metadata requires a correlated completed result");
        }
        if (response.result["_meta"] !== undefined && !isControlObject(response.result["_meta"])) {
          throw new TypeError("Modern MCP metadata has malformed result metadata");
        }
        return response.result;
      }
    } catch (error) {
      if (unanswered) throw new McpLegacyServerError("MCP server did not answer server/discover");
      throw error;
    } finally {
      clearTimeout(probing);
      signal.removeEventListener("abort", stop);
    }
  };
  try {
    const discovery = await request("server/discover");
    assertCurrent();
    const versions = discovery["supportedVersions"];
    const capabilities = discovery["capabilities"];
    if (
      !Array.isArray(versions) ||
      versions.length === 0 ||
      versions.length > 32 ||
      versions.some(
        (version) => typeof version !== "string" || version.length === 0 || version.length > 128,
      ) ||
      new Set(versions).size !== versions.length ||
      !versions.includes(protocolVersion)
    ) {
      throw new TypeError("Modern MCP discovery does not support the selected version");
    }
    if (
      !isControlObject(capabilities) ||
      Object.values(capabilities).some((capability) => !isControlObject(capability))
    ) {
      throw new TypeError("Modern MCP discovery has malformed capabilities");
    }
    const toolsCapability = capabilities["tools"];
    if (
      isControlObject(toolsCapability) &&
      toolsCapability["listChanged"] !== undefined &&
      typeof toolsCapability["listChanged"] !== "boolean"
    ) {
      throw new TypeError("Modern MCP discovery has malformed tools capability");
    }
    const meta = discovery["_meta"];
    const serverInfo = isControlObject(meta)
      ? meta["io.modelcontextprotocol/serverInfo"]
      : undefined;
    if (serverInfo !== undefined && !implementationInfo(serverInfo))
      throw new TypeError("Modern MCP discovery has malformed serverInfo");
    const tools: ControlObject[] = [];
    const transportTools: NonNullable<StatelessHttpTransportOptions["tools"]>[number][] = [];
    const excludedTools: string[] = [];
    const schemas: Record<string, ControlValue> = Object.create(null);
    const names = new Set<string>();
    const cursors = new Set<string>();
    if (toolsCapability !== undefined) {
      let cursor: string | undefined;
      for (let page = 0; ; page++) {
        if (page >= 16) throw new RangeError("Modern MCP tool listing exceeded its page limit");
        const listed = await request("tools/list", cursor);
        assertCurrent();
        const definitions = listed["tools"];
        if (!Array.isArray(definitions))
          throw new TypeError("Modern MCP tool listing has malformed tools");
        for (const definition of definitions) {
          if (
            !isControlObject(definition) ||
            typeof definition["name"] !== "string" ||
            !/^[A-Za-z0-9_.-]{1,128}$/u.test(definition["name"]) ||
            !isControlObject(definition["inputSchema"]) ||
            definition["inputSchema"]["type"] !== "object" ||
            (definition["description"] !== undefined &&
              typeof definition["description"] !== "string") ||
            (definition["title"] !== undefined && typeof definition["title"] !== "string")
          ) {
            throw new TypeError("Modern MCP tool listing has a malformed descriptor");
          }
          const name = definition["name"];
          if (names.has(name)) throw new TypeError("Modern MCP tool listing has duplicate names");
          names.add(name);
          if (names.size > 64)
            throw new RangeError("Modern MCP tool listing exceeded its tool limit");
          try {
            captureModernToolHeaders({ [name]: definition["inputSchema"] });
          } catch (error) {
            if (
              !(error instanceof TypeError) ||
              error.message !== "Modern MCP HTTP tool has an invalid header annotation"
            )
              throw error;
            excludedTools.push(name);
            continue;
          }
          schemas[name] = definition["inputSchema"];
          transportTools.push({ name, inputSchema: definition["inputSchema"] });
          tools.push(definition);
        }
        const next = listed["nextCursor"];
        if (next === undefined) break;
        if (
          typeof next !== "string" ||
          next.length === 0 ||
          next.length > 1024 ||
          cursors.has(next)
        ) {
          throw new TypeError("Modern MCP tool listing has an invalid or repeated cursor");
        }
        cursors.add(next);
        cursor = next;
      }
    }
    // Apply the producer's aggregate schema limits as well as its per-definition checks.
    captureModernToolHeaders(schemas);
    freezeMetadata(schemas);
    freezeMetadata(capabilities);
    for (const tool of tools) freezeMetadata(tool);
    if (serverInfo !== undefined) freezeMetadata(serverInfo);
    assertCurrent();
    return Object.freeze({
      protocolVersion: protocolVersion,
      clientInfo,
      capabilities,
      ...(client ? { client } : {}),
      ...(serverInfo === undefined ? {} : { serverInfo }),
      ...(typeof discovery["instructions"] === "string"
        ? { instructions: discovery["instructions"] }
        : {}),
      toolsSupported: toolsCapability !== undefined,
      tools: Object.freeze(tools),
      excludedTools: Object.freeze(excludedTools),
      modernToolSchemas: schemas,
      createTransport(authorizeInvocation?: () => boolean) {
        assertCurrent();
        return open(transportTools, authorizeInvocation);
      },
    });
  } finally {
    bootstrap.close();
  }
}
