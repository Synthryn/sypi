import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";
import type { ModernHttpGeneration } from "./modern-http-generation.ts";
import { STDIO_REQUEST_PREFIX } from "./modern-stdio.ts";
import { isControlObject } from "../../../protocol/src/value-guards.ts";
import { McpHttpConnectionError, McpSubmissionDeniedError } from "./http-transport-shared.ts";
import type { CurrentMcpInvocationResult } from "./invocation.ts";

export interface ModernMcpRequest {
  readonly id: string;
  readonly method: ModernMethod;
  readonly params: ControlObject;
  readonly frame: Uint8Array;
}
type ModernMethod =
  | "tools/call"
  | "resources/list"
  | "resources/read"
  | "prompts/list"
  | "prompts/get"
  | "subscriptions/listen";
export function prepareModernMcpRequest(
  generation: ModernHttpGeneration,
  method: ModernMethod,
  params: ControlObject,
): ModernMcpRequest {
  const id = `${STDIO_REQUEST_PREFIX}${randomUUID()}`;
  return {
    id,
    method,
    params,
    frame: encodeRpcRequest(method, id, {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": generation.protocolVersion,
        "io.modelcontextprotocol/clientInfo": generation.clientInfo,
        "io.modelcontextprotocol/clientCapabilities": generation.client?.capabilities ?? {},
      },
    }),
  };
}

interface ModernMcpExchange {
  readonly generation: ModernHttpGeneration;
  readonly request: ModernMcpRequest;
  readonly ownerSignal: AbortSignal;
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
  readonly current: () => boolean;
  readonly authorize: () => boolean;
  readonly validate: (value: ControlValue) => ControlObject | undefined;
  readonly notification: (method: string) => void;
  readonly invalidate: () => void;
  readonly account?: (bytes: number) => void;
}

/** Rounds of `input_required` one call may take before it is given up. */
const MAX_INPUT_ROUNDS = 4;
const INPUT_METHODS = new Set(["tools/call", "resources/read", "prompts/get"]);

/**
 * One captured stateless request, plus the retries a server's `input_required` asks for. Only what
 * the person's settings offered the server is answered; anything else ends the call.
 */
export async function exchangeModernMcp(
  input: ModernMcpExchange,
): Promise<CurrentMcpInvocationResult> {
  let request = input.request;
  for (let round = 0; ; round++) {
    const outcome = await exchangeOnce({ ...input, request });
    if (!("inputRequired" in outcome)) return outcome;
    if (round === MAX_INPUT_ROUNDS) return { status: "denied" };
    const inputResponses = await answerInput(input, outcome.inputRequired);
    if (!inputResponses) return { status: "denied" };
    const state = outcome.inputRequired["requestState"];
    request = prepareModernMcpRequest(input.generation, input.request.method, {
      ...input.request.params,
      inputResponses,
      ...(typeof state === "string" ? { requestState: state } : {}),
    });
  }
}

async function answerInput(
  input: ModernMcpExchange,
  result: ControlObject,
): Promise<ControlObject | undefined> {
  const asked = result["inputRequests"] ?? {};
  if (!isControlObject(asked) || Object.keys(asked).length > 16) return undefined;
  const signal = input.signal
    ? AbortSignal.any([input.ownerSignal, input.signal])
    : input.ownerSignal;
  const answers: Record<string, ControlValue> = {};
  for (const [name, request] of Object.entries(asked)) {
    if (!isControlObject(request) || typeof request["method"] !== "string") return undefined;
    if (signal.aborted || !input.current()) return undefined;
    try {
      const reply = await input.generation.client?.handle(
        request["method"],
        request["params"],
        signal,
      );
      if (!reply || !("result" in reply)) return undefined;
      answers[name] = reply.result;
    } catch {
      return undefined;
    }
  }
  return answers;
}

async function exchangeOnce(
  input: ModernMcpExchange,
): Promise<CurrentMcpInvocationResult | { readonly inputRequired: ControlObject }> {
  const current = () => !input.ownerSignal.aborted && !input.signal?.aborted && input.current();
  const authorized = () => {
    try {
      return current() && input.authorize();
    } catch {
      return false;
    }
  };
  if (!authorized()) return { status: "denied" };
  const { id, frame } = input.request;
  let transport: CurrentMcpTransport | undefined;
  let timer: NodeJS.Timeout | undefined;
  let rejectStopped!: (reason: Error) => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    rejectStopped = reject;
  });
  void stopped.catch(() => {});
  const stop = () => {
    rejectStopped(new Error("Modern MCP exchange stopped"));
    try {
      transport?.close();
    } catch {
      input.invalidate();
    }
  };
  input.ownerSignal.addEventListener("abort", stop, { once: true });
  input.signal?.addEventListener("abort", stop, { once: true });
  let sent = false;
  let accepted: ControlObject | undefined;
  let inputRequired: ControlObject | undefined;
  try {
    transport = input.generation.createTransport(authorized);
    const owned = transport;
    if (!authorized()) return { status: "denied" };
    const deadline = performance.now() + input.timeoutMs;
    timer = setTimeout(stop, input.timeoutMs);
    // Keep the final current-grant check adjacent to the transport's POST boundary.
    input.account?.(frame.byteLength);
    sent = true;
    const send = transport.send(frame);
    const receive = async () => {
      let bytes = frame.byteLength;
      for (let frames = 0; frames < 256; frames++) {
        const responseFrame = await owned.receive();
        bytes += responseFrame.byteLength;
        input.account?.(responseFrame.byteLength);
        if (
          performance.now() >= deadline ||
          responseFrame.byteLength > MAX_CONTROL_FRAME_BYTES ||
          bytes > 4 * MAX_CONTROL_FRAME_BYTES ||
          !current()
        )
          throw new Error("Modern MCP exchange exceeded its live boundary");
        const response = parseRpcEnvelope(responseFrame);
        if (response.kind === "notification") {
          input.notification(response.method);
          if (frames % 16 === 15) await yieldToEventLoop();
          continue;
        }
        if (response.kind !== "response" || response.id !== id || !("result" in response))
          throw new TypeError("Modern MCP exchange requires its correlated result");
        if (
          INPUT_METHODS.has(input.request.method) &&
          isControlObject(response.result) &&
          response.result["resultType"] === "input_required"
        ) {
          inputRequired = response.result;
          return;
        }
        const value = input.validate(response.result);
        if (
          !value ||
          (value["resultType"] !== undefined && value["resultType"] !== "complete") ||
          !authorized()
        )
          throw new TypeError("Modern MCP exchange has no authorized completed result");
        accepted = value;
        return;
      }
      throw new RangeError("Modern MCP exchange exceeded its frame limit");
    };
    await Promise.race([Promise.all([send, receive()]), stopped]);
    if (inputRequired) return { inputRequired };
    if (accepted) return { status: "completed", value: accepted };
    input.invalidate();
    return { status: "unknown" };
  } catch (error) {
    if (accepted) return { status: "completed", value: accepted };
    if (error instanceof McpSubmissionDeniedError) return { status: "denied" };
    if (sent) input.invalidate();
    return {
      status: sent ? "unknown" : "denied",
      ...(error instanceof McpHttpConnectionError ? { diagnostic: error.message } : {}),
    };
  } finally {
    clearTimeout(timer);
    input.ownerSignal.removeEventListener("abort", stop);
    input.signal?.removeEventListener("abort", stop);
    try {
      transport?.close();
    } catch {
      input.invalidate();
    }
  }
}
