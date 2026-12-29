import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { EventEmitter } from "node:events";

const CONTEXT_METHODS = Object.freeze({
  "resources/list": true,
  "resources/read": true,
  "prompts/list": true,
  "prompts/get": true,
});

// One wire fixture per selected revision; no protocol version is rewritten by the client.
export function revisionPeer(version, emit, options = {}) {
  const context = (message) => {
    if (!Object.hasOwn(CONTEXT_METHODS, message.method) || !options.contextReply) return false;
    const result = options.contextReply(message);
    emit(
      result === undefined
        ? {
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32601, message: "Unsupported context method" },
          }
        : {
            jsonrpc: "2.0",
            id: message.id,
            result: { ...(version === "2026-07-28" ? { resultType: "complete" } : {}), ...result },
          },
    );
    return true;
  };
  if (version === "2026-07-28")
    return (message) => {
      if (message.method === "server/discover")
        emit({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            resultType: "complete",
            supportedVersions: options.supportedVersions ?? [version],
            capabilities: options.capabilities ?? { tools: {} },
            ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
            _meta: {
              "io.modelcontextprotocol/serverInfo": { name: "modern-fixture", version: "1" },
            },
          },
        });
      else if (message.method === "tools/list")
        emit({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            resultType: "complete",
            tools: options.tools?.() ?? [{ name: "echo", inputSchema: { type: "object" } }],
          },
        });
      else if (message.method === "tools/call") {
        options.onToolCall?.(message);
        emit({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            resultType: "complete",
            content: [{ type: "text", text: version }],
            structuredContent: { revision: version },
          },
        });
      } else if (message.id !== undefined && !context(message))
        emit({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "Unsupported fixture method" },
        });
    };
  let initialized = false;
  return (message) => {
    if (message.method === "initialize") {
      emit({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: version,
          serverInfo: { name: "revision-fixture", version: "1" },
          capabilities: options.capabilities ?? { tools: {} },
          ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
        },
      });
    } else if (message.method === "notifications/initialized") initialized = true;
    else if (message.method === "tools/list" && initialized) {
      emit({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          tools: options.tools?.() ?? [{ name: "echo", inputSchema: { type: "object" } }],
        },
      });
    } else if (message.method === "tools/call" && initialized) {
      options.onToolCall?.(message);
      if (message.params.arguments.rpcError) {
        const error = { code: -32000, message: "Fixture failure" };
        return emit({ jsonrpc: "2.0", id: message.id, error });
      }
      if (message.params.arguments.elicit)
        emit({
          jsonrpc: "2.0",
          id: "elicitation",
          method: "elicitation/create",
          params: {
            message: "Fixture input",
            requestedSchema: { type: "object", properties: {} },
          },
        });
      if (message.params.arguments.wait) {
        emit({
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: { progressToken: "fixture", progress: 1 },
        });
      } else
        emit({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            content: [{ type: "text", text: version }],
            ...(message.params.arguments.fail ? { isError: true } : {}),
            ...(["2025-06-18", "2025-11-25"].includes(version) ||
            message.params.arguments.forceStructured
              ? { structuredContent: { revision: version } }
              : {}),
          },
        });
    } else if (initialized) context(message);
  };
}

export async function httpRevisionFixture(version, options = {}) {
  let stream;
  let emit;
  const messages = [];
  const listeners = new Set();
  const listenerEvents = new EventEmitter();
  const answers = new Map();
  let streams = 0;
  const peer = revisionPeer(version, (message) => emit(message), options);
  const server = createServer(async (request, response) => {
    if (version === "2026-07-28" && request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    if (request.method === "GET" && version === "2024-11-05") {
      stream = response;
      streams += 1;
      response.on("close", () => {
        streams -= 1;
      });
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("event: endpoint\ndata: /messages?session=fixture\n\n");
      return;
    }
    if (request.method === "GET") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
      const listener = { response, notifications: {}, id: undefined };
      listeners.add(listener);
      listenerEvents.emit("change", listeners.size);
      response.on("close", () => {
        listeners.delete(listener);
        listenerEvents.emit("change", listeners.size);
      });
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const message = JSON.parse(body);
    messages.push(message);
    if (version === "2026-07-28") {
      const meta = message.params?.["_meta"];
      const region =
        message.method === "tools/call" ? message.params?.arguments?.region : undefined;
      if (
        meta?.["io.modelcontextprotocol/protocolVersion"] !== version ||
        !meta?.["io.modelcontextprotocol/clientCapabilities"] ||
        (options.requireClientInfo &&
          (typeof meta?.["io.modelcontextprotocol/clientInfo"]?.name !== "string" ||
            typeof meta?.["io.modelcontextprotocol/clientInfo"]?.version !== "string")) ||
        request.headers["mcp-protocol-version"] !== version ||
        request.headers["mcp-method"] !== message.method ||
        ((message.method === "tools/call" ||
          message.method === "prompts/get" ||
          message.method === "resources/read") &&
          request.headers["mcp-name"] !==
            message.params[message.method === "resources/read" ? "uri" : "name"]) ||
        (region !== undefined && request.headers["mcp-param-region"] !== region)
      ) {
        response.writeHead(400, { "content-type": "application/json" }).end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32020, message: "Fixture metadata/header mismatch" },
          }),
        );
        return;
      }
      if (message.method === "subscriptions/listen") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        const listener = { response, notifications: message.params.notifications, id: message.id };
        listeners.add(listener);
        listenerEvents.emit("change", listeners.size);
        response.on("close", () => {
          listeners.delete(listener);
          listenerEvents.emit("change", listeners.size);
        });
        response.write(
          `data: ${JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/subscriptions/acknowledged",
            params: {
              _meta: { "io.modelcontextprotocol/subscriptionId": message.id },
              notifications: message.params.notifications,
            },
          })}\n\n`,
        );
        return;
      }
      emit = (value) => {
        if (options.omitResultType && value.result) delete value.result.resultType;
        if (
          message.method === "tools/call" &&
          value.result &&
          Object.hasOwn(options, "toolResultType")
        )
          value.result.resultType = options.toolResultType;
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
      };
      peer(message);
      return;
    }
    if (message.method === undefined && answers.has(message.id)) {
      answers.get(message.id)(message);
      answers.delete(message.id);
      response.writeHead(202).end();
    } else if (version === "2024-11-05") {
      emit = (value) => stream.write(`event: message\ndata: ${JSON.stringify(value)}\n\n`);
      peer(message);
      response.writeHead(202).end();
    } else if (message.id === undefined) {
      peer(message);
      response.writeHead(202).end();
    } else {
      if (message.params?.arguments?.crash) return void request.socket.destroy();
      if (message.method === "resources/subscribe") {
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }));
        return;
      }
      emit = (value) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(value));
      };
      if (message.params?.arguments?.wait) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        emit = (value) => response.write(`data: ${JSON.stringify(value)}\n\n`);
      }
      peer(message);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    endpoint: `http://127.0.0.1:${server.address().port}/mcp`,
    messages,
    /** Open 2024-11-05 event streams, which `listeners` does not count. */
    get streams() {
      return streams;
    },
    get listeners() {
      return listeners.size;
    },
    waitForListeners(count) {
      if (listeners.size === count) return Promise.resolve();
      return new Promise((resolve) => {
        const changed = (size) => {
          if (size !== count) return;
          listenerEvents.off("change", changed);
          resolve();
        };
        listenerEvents.on("change", changed);
      });
    },
    /** Asks the client `method` over the 2024-11-05 event stream and resolves with its answer. */
    request(method, params = {}) {
      const id = `fixture-${answers.size + messages.length}`;
      const answered = new Promise((resolve) => answers.set(id, resolve));
      stream.write(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n\n`,
      );
      return answered;
    },
    notify(method, params = {}) {
      for (const listener of listeners) {
        const field = {
          "notifications/tools/list_changed": "toolsListChanged",
          "notifications/prompts/list_changed": "promptsListChanged",
          "notifications/resources/list_changed": "resourcesListChanged",
        }[method];
        if (
          listener.id !== undefined &&
          (field
            ? listener.notifications[field] !== true
            : !listener.notifications.resourceSubscriptions?.includes(params.uri))
        )
          continue;
        listener.response.write(
          `data: ${JSON.stringify({
            jsonrpc: "2.0",
            method,
            params: {
              ...params,
              ...(listener.id === undefined
                ? {}
                : {
                    _meta: { "io.modelcontextprotocol/subscriptionId": listener.id },
                  }),
            },
          })}\n\n`,
        );
      }
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve, reject) =>
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        }),
      );
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[3]) appendFileSync(process.argv[3], "started\n");
  if (process.argv[4] === "ignore-eof") setInterval(() => {}, 1000);
  let listings = 0;
  const peer = revisionPeer(
    process.argv[2],
    (message) => process.stdout.write(JSON.stringify(message) + "\n"),
    {
      ...(process.argv[4] === "refresh"
        ? {
            tools: () => [
              {
                name: "echo",
                inputSchema: {
                  type: "object",
                  properties: { value: { type: ++listings === 1 ? "string" : "number" } },
                  required: ["value"],
                },
              },
            ],
          }
        : {}),
      ...(process.argv[5]
        ? {
            onToolCall: (message) =>
              appendFileSync(process.argv[5], JSON.stringify(message.params) + "\n"),
          }
        : {}),
    },
  );
  createInterface({ input: process.stdin }).on("line", (line) => peer(JSON.parse(line)));
}
