import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";
import { captureModernToolHeaders } from "./modern-http-headers.ts";
import { createStatelessHttpTransport } from "./streamable-http-transport.ts";
import { type StatelessHttpTransportOptions } from "./http-transport-shared.ts";

export interface ModernHttpGenerationOptions extends Omit<
  StatelessHttpTransportOptions,
  "protocolVersion" | "tools"
> {
  readonly protocolVersion: "2026-07-28";
  readonly clientInfo: ControlObject;
}

export interface ModernHttpGeneration {
  readonly protocolVersion: "2026-07-28";
  readonly clientInfo: ControlObject;
  readonly capabilities: ControlObject;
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

function object(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function freeze(value: ControlValue | undefined): void {
  if (value === null || typeof value !== "object") return;
  for (const child of Object.values(value)) freeze(child);
  Object.freeze(value);
}

function implementationInfo(value: ControlValue | undefined): value is ControlObject {
  return (
    object(value) &&
    typeof value["name"] === "string" &&
    value["name"].length > 0 &&
    value["name"].length <= 128 &&
    typeof value["version"] === "string" &&
    value["version"].length > 0 &&
    value["version"].length <= 128
  );
}

/** Private, unactivated metadata generation captured under one endpoint and live authority. */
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
    !object(captured.params) ||
    !implementationInfo(captured.params["clientInfo"])
  ) {
    throw new TypeError("Modern MCP discovery requires client name and version");
  }
  const clientInfo = captured.params["clientInfo"];
  freeze(clientInfo);
  const options = Object.freeze({
    protocolVersion: input.protocolVersion,
    endpoint: input.endpoint,
    fetch: input.fetch,
    ...(input.authentication ? { authentication: Object.freeze({ ...input.authentication }) } : {}),
    signal: input.signal,
    isCurrentAuthority: input.isCurrentAuthority,
    limits: Object.freeze({ ...input.limits }),
  } satisfies StatelessHttpTransportOptions);
  const assertCurrent = () => {
    if (options.signal.aborted)
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error("Modern MCP generation aborted");
    let current = false;
    try {
      current = options.isCurrentAuthority();
    } catch {
      /* A broken authority predicate grants nothing. */
    }
    if (!current) throw new Error("Modern MCP generation authority is no longer current");
  };
  assertCurrent();
  const bootstrap = createStatelessHttpTransport(options);
  let nextId = 1;
  const request = async (
    method: "server/discover" | "tools/list",
    cursor?: string,
  ): Promise<ControlObject> => {
    assertCurrent();
    const id = nextId++;
    const params: ControlObject = {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": options.protocolVersion,
        "io.modelcontextprotocol/clientInfo": clientInfo,
        "io.modelcontextprotocol/clientCapabilities": {},
      },
      ...(cursor === undefined ? {} : { cursor }),
    };
    await bootstrap.send(encodeRpcRequest(method, id, params));
    assertCurrent();
    while (true) {
      const frame = await bootstrap.receive();
      assertCurrent();
      const response = parseRpcEnvelope(frame);
      if (response.kind === "notification") continue;
      if (
        response.kind !== "response" ||
        response.id !== id ||
        !("result" in response) ||
        !object(response.result) ||
        (response.result["resultType"] !== undefined &&
          response.result["resultType"] !== "complete")
      ) {
        throw new TypeError("Modern MCP metadata requires a correlated completed result");
      }
      if (response.result["_meta"] !== undefined && !object(response.result["_meta"])) {
        throw new TypeError("Modern MCP metadata has malformed result metadata");
      }
      return response.result;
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
      !versions.includes(options.protocolVersion)
    ) {
      throw new TypeError("Modern MCP discovery does not support the selected version");
    }
    if (
      !object(capabilities) ||
      Object.values(capabilities).some((capability) => !object(capability))
    ) {
      throw new TypeError("Modern MCP discovery has malformed capabilities");
    }
    const toolsCapability = capabilities["tools"];
    if (
      object(toolsCapability) &&
      toolsCapability["listChanged"] !== undefined &&
      typeof toolsCapability["listChanged"] !== "boolean"
    ) {
      throw new TypeError("Modern MCP discovery has malformed tools capability");
    }
    const meta = discovery["_meta"];
    const serverInfo = object(meta) ? meta["io.modelcontextprotocol/serverInfo"] : undefined;
    if (serverInfo !== undefined && !implementationInfo(serverInfo))
      throw new TypeError("Modern MCP discovery has malformed serverInfo");
    const tools: ControlObject[] = [];
    const transportTools: NonNullable<StatelessHttpTransportOptions["tools"]>[number][] = [];
    const excludedTools: string[] = [];
    const schemas: Record<string, ControlValue> = Object.create(null) as Record<
      string,
      ControlValue
    >;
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
            !object(definition) ||
            typeof definition["name"] !== "string" ||
            !/^[A-Za-z0-9_.-]{1,128}$/u.test(definition["name"]) ||
            !object(definition["inputSchema"]) ||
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
    freeze(schemas);
    freeze(capabilities);
    for (const tool of tools) freeze(tool);
    if (serverInfo !== undefined) freeze(serverInfo);
    assertCurrent();
    return Object.freeze({
      protocolVersion: options.protocolVersion,
      clientInfo,
      capabilities,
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
        return createStatelessHttpTransport({
          ...options,
          tools: transportTools,
          ...(authorizeInvocation === undefined
            ? {}
            : { authorizeSubmission: authorizeInvocation }),
        });
      },
    });
  } finally {
    bootstrap.close();
  }
}
