import { parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ModernHttpGeneration } from "./modern-http-generation.ts";
import { prepareModernMcpRequest } from "./modern-exchange.ts";
import { isControlObject } from "../../../protocol/src/value-guards.ts";
const fields = {
  toolsListChanged: "notifications/tools/list_changed",
  promptsListChanged: "notifications/prompts/list_changed",
  resourcesListChanged: "notifications/resources/list_changed",
} as const;

/** One bounded stream per enabled generation; closing never replays or refreshes work. */
export async function listenModernMcp(input: {
  readonly generation: ModernHttpGeneration;
  readonly resources: readonly string[];
  readonly signal: AbortSignal;
  readonly current: () => boolean;
  readonly notification: (method: string, uri?: string) => void;
  readonly unavailable: () => void;
}): Promise<() => void> {
  const notifications: Record<string, ControlValue> = {};
  for (const family of ["tools", "prompts", "resources"] as const) {
    const capability = input.generation.capabilities[family];
    if (isControlObject(capability) && capability["listChanged"] === true)
      notifications[`${family}ListChanged`] = true;
  }
  const resources = input.generation.capabilities["resources"];
  if (isControlObject(resources) && resources["subscribe"] === true && input.resources.length)
    notifications["resourceSubscriptions"] = [...input.resources];
  if (!Object.keys(notifications).length) return () => {};
  const request = prepareModernMcpRequest(input.generation, "subscriptions/listen", {
    notifications,
  });
  const envelope = parseRpcEnvelope(request.frame);
  if (envelope.kind !== "request") throw new Error("Invalid MCP listen request");
  const transport = input.generation.createTransport(
    () => !input.signal.aborted && input.current(),
  );
  let closed = false;
  let acknowledged: ControlObject | undefined;
  let ready!: () => void;
  let failed!: (error: unknown) => void;
  const admission = new Promise<void>((resolve, reject) => {
    ready = resolve;
    failed = reject;
  });
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    input.signal.removeEventListener("abort", close);
    transport.close();
    failed(new Error("MCP listener closed before acknowledgment"));
  };
  const timer = setTimeout(() => {
    failed(new Error("MCP listen acknowledgment timed out"));
    close();
  }, 10_000);
  input.signal.addEventListener("abort", close, { once: true });
  if (input.signal.aborted) close();
  void (async () => {
    try {
      await transport.send(request.frame);
      while (input.current()) {
        const message = parseRpcEnvelope(await transport.receive());
        if (closed || input.signal.aborted || !input.current()) break;
        if (message.kind === "response" && message.id === envelope.id) {
          if (
            !acknowledged ||
            !("result" in message) ||
            !isControlObject(message.result) ||
            message.result["resultType"] !== "complete"
          )
            throw new Error("MCP listener ended without a completed subscription");
          break;
        }
        if (
          message.kind !== "notification" ||
          !isControlObject(message.params) ||
          !isControlObject(message.params["_meta"]) ||
          message.params["_meta"]["io.modelcontextprotocol/subscriptionId"] !== envelope.id
        )
          throw new Error("MCP listener received an uncorrelated message");
        if (!acknowledged) {
          const honored = message.params["notifications"];
          if (
            message.method !== "notifications/subscriptions/acknowledged" ||
            !isControlObject(honored)
          )
            throw new Error("MCP listener requires acknowledgment first");
          for (const [field, value] of Object.entries(honored)) {
            const requested = notifications[field];
            if (field === "resourceSubscriptions") {
              if (
                !Array.isArray(value) ||
                !Array.isArray(requested) ||
                value.some((uri) => typeof uri !== "string" || !requested.includes(uri))
              )
                throw new Error("MCP listener acknowledged unrequested resources");
            } else if (!(field in fields) || value !== true || requested !== true)
              throw new Error("MCP listener acknowledged unrequested notifications");
          }
          acknowledged = honored;
          clearTimeout(timer);
          ready();
          continue;
        }
        if (message.method === "notifications/resources/updated") {
          const uri = message.params["uri"];
          if (
            typeof uri !== "string" ||
            !Array.isArray(acknowledged["resourceSubscriptions"]) ||
            !acknowledged["resourceSubscriptions"].includes(uri)
          )
            throw new Error("MCP listener received an unrequested resource update");
          input.notification(message.method, uri);
        } else {
          const field = Object.entries(fields).find(([, method]) => method === message.method)?.[0];
          if (!field || acknowledged[field] !== true)
            throw new Error("MCP listener received an unrequested notification");
          input.notification(message.method);
        }
      }
      if (!closed && input.current()) input.unavailable();
    } catch (error) {
      failed(error);
      if (!closed && input.current()) input.unavailable();
    } finally {
      close();
    }
  })();
  try {
    await admission;
    return close;
  } catch (error) {
    close();
    throw error;
  }
}
