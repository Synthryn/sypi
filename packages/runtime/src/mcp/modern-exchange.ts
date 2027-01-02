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
import {
  isMcpNotice,
  McpHttpConnectionError,
  McpSubmissionDeniedError,
} from "./http-transport-shared.ts";
import { refusedCallResult } from "./catalogue-validation.ts";
import { PROGRESS_CEILING } from "./tool-catalogue.ts";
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
        ...(INVOCATIONS.has(method) ? { progressToken: id } : {}),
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
/** A call, unlike a listing, may be asked for input, and an error is its result. */
const INVOCATIONS = new Set(["tools/call", "resources/read", "prompts/get"]);

/** The server received the call and it was not finished: a failed result that says why. */
function abandoned(reason: string): CurrentMcpInvocationResult {
  const text = `The server received this call and asked for input, and the call was not finished: ${reason}`;
  return { status: "completed", value: { isError: true, content: [{ type: "text", text }] } };
}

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
    if (!("inputRequired" in outcome))
      return round > 0 && outcome.status === "denied"
        ? abandoned("its permission is no longer current")
        : outcome;
    if (round === MAX_INPUT_ROUNDS)
      return abandoned(`the server asked more than ${MAX_INPUT_ROUNDS} times`);
    const answered = await answerInput(input, outcome.inputRequired);
    if (typeof answered === "string") return abandoned(answered);
    const state = outcome.inputRequired["requestState"];
    request = prepareModernMcpRequest(input.generation, input.request.method, {
      ...input.request.params,
      inputResponses: answered,
      ...(typeof state === "string" ? { requestState: state } : {}),
    });
  }
}

/** The answers to send back, or why there are none. */
async function answerInput(
  input: ModernMcpExchange,
  result: ControlObject,
): Promise<ControlObject | string> {
  const asked = result["inputRequests"] ?? {};
  if (!isControlObject(asked) || Object.keys(asked).length > 16)
    return "its input requests are malformed";
  const signal = input.signal
    ? AbortSignal.any([input.ownerSignal, input.signal])
    : input.ownerSignal;
  const answers: Record<string, ControlValue> = {};
  for (const [name, request] of Object.entries(asked)) {
    if (!isControlObject(request) || typeof request["method"] !== "string")
      return "its input requests are malformed";
    if (signal.aborted || !input.current()) return "it was cancelled";
    const method = request["method"].slice(0, 100);
    try {
      const reply = await input.generation.client?.handle(method, request["params"], signal);
      if (!reply) return `${method} is not offered to this server`;
      if (!("result" in reply)) return `${method}: ${reply.error.message}`;
      answers[name] = reply.result;
    } catch {
      return `${method} could not be answered`;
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
    const started = performance.now();
    let deadline = started + input.timeoutMs;
    timer = setTimeout(stop, input.timeoutMs);
    // As on the older path: each progress notice restarts the limit, up to a ceiling.
    const progress = () => {
      deadline = Math.min(
        performance.now() + input.timeoutMs,
        started + input.timeoutMs * PROGRESS_CEILING,
      );
      clearTimeout(timer);
      timer = setTimeout(stop, deadline - performance.now());
    };
    // Keep the final current-grant check adjacent to the transport's POST boundary.
    input.account?.(frame.byteLength);
    sent = true;
    const send = transport.send(frame);
    const receive = async () => {
      let bytes = frame.byteLength;
      // Log and progress notices are not part of a reply and use none of its allowance.
      for (let frames = 0, received = 1; frames < 256; received++) {
        const responseFrame = await owned.receive();
        const response = parseRpcEnvelope(responseFrame);
        if (!isMcpNotice(response)) {
          frames++;
          bytes += responseFrame.byteLength;
        }
        input.account?.(responseFrame.byteLength);
        if (
          performance.now() >= deadline ||
          responseFrame.byteLength > MAX_CONTROL_FRAME_BYTES ||
          bytes > 4 * MAX_CONTROL_FRAME_BYTES ||
          !current()
        )
          throw new Error("Modern MCP exchange exceeded its live boundary");
        if (response.kind === "notification") {
          if (
            response.method === "notifications/progress" &&
            isControlObject(response.params) &&
            response.params["progressToken"] === id
          )
            progress();
          input.notification(response.method);
          if (received % 16 === 0) await yieldToEventLoop();
          continue;
        }
        if (response.kind !== "response" || response.id !== id)
          throw new TypeError("Modern MCP exchange requires its correlated result");
        const invocation = INVOCATIONS.has(input.request.method);
        if ("error" in response) {
          if (!invocation || !authorized())
            throw new TypeError("Modern MCP exchange has no authorized completed result");
          accepted = refusedCallResult(response.error);
          return;
        }
        if (
          invocation &&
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
