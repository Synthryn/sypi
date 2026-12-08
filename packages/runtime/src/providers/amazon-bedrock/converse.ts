import { encodeRpcNotification, parseRpcEnvelope } from "../../../../protocol/src/rpc-envelope.ts";
import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import { createSafeProgress, reflectsSelectedCredential } from "../_shared/safe-progress.ts";
import {
  BedrockProtocolError,
  MAX_MODEL_LENGTH,
  MAX_REGION_LENGTH,
  MAX_STREAM_BYTES,
  object,
  ownData,
  protocolError,
  text,
} from "./converse-protocol.ts";
import { failure, payloadReflectsCredential, success } from "./converse-result.ts";
import { decodeFrame, frameLength } from "./converse-eventstream.ts";

export interface BedrockConverseSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly region: string;
  readonly model: string;
}

/** Native Converse request fields; model and bearer identity are selected separately. */
interface BedrockConverseRequest {
  readonly selection: BedrockConverseSelection;
  readonly body: ControlObject;
  readonly signal?: AbortSignal;
  readonly onProgress?: (text: string) => void;
  readonly onToolInput?: (text: string) => void;
}

export interface BedrockConverseRawEvent {
  readonly type: string;
  readonly messageType: string;
  /** All decoded EventStream headers, with typed opaque values preserved. */
  readonly headers: ControlObject;
  /** Exact encoded header bytes, base64 encoded. */
  readonly headerBytes: string;
  /** Exact UTF-8 JSON payload from the EventStream frame. */
  readonly data: string;
  /** Parsed native Converse event, including provider-specific fields. */
  readonly payload: ControlObject;
}

export interface BedrockConverseToolCall {
  readonly index: number;
  readonly id: string;
  readonly name: string;
  readonly input: ControlObject;
}

export type BedrockConverseError =
  | { readonly kind: "provider"; readonly code?: string; readonly message?: string }
  | {
      readonly kind: "unauthorized" | "rate-limited" | "http" | "redirect";
      readonly status: number;
    }
  | {
      readonly kind: "transport" | "protocol" | "cancelled";
      readonly phase?: "request" | "stream";
      readonly reason?: string;
      readonly status?: number;
    }
  | { readonly kind: "cancelled-before-send" };

export interface ResultBase {
  readonly provider: "amazon-bedrock-converse";
  readonly accountId: string;
  readonly region: string;
  readonly model: string;
  readonly text: string;
  readonly toolCalls: readonly BedrockConverseToolCall[];
  /** Complete assistant message suitable for native Converse history, only on success. */
  readonly message: ControlObject | null;
  readonly stopReason: string | null;
  readonly additionalModelResponseFields: ControlValue | null;
  readonly usage: ControlObject | null;
  /** Full metadata event, including metrics and any provider additions. */
  readonly metadata: ControlObject | null;
  readonly events: readonly BedrockConverseRawEvent[];
}

export type BedrockConverseResult =
  | (ResultBase & { readonly status: "completed" })
  | (ResultBase & {
      readonly status: "failed";
      readonly error: Extract<BedrockConverseError, { kind: "provider" }>;
    })
  | (ResultBase & {
      readonly status: "rejected";
      readonly error: Extract<
        BedrockConverseError,
        { kind: "unauthorized" | "rate-limited" | "http" | "redirect" }
      >;
    })
  | (ResultBase & {
      readonly status: "unknown";
      readonly error: Extract<
        BedrockConverseError,
        { kind: "transport" | "protocol" | "cancelled" }
      >;
    })
  | (ResultBase & {
      readonly status: "cancelled";
      readonly error: Extract<BedrockConverseError, { kind: "cancelled-before-send" }>;
    });

interface PinnedSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly region: string;
  readonly model: string;
}

interface MutableBlock {
  readonly index: number;
  readonly start: ControlObject;
  readonly toolId?: string;
  readonly toolName?: string;
  text: string;
  toolInput: string;
  toolInputBytes: number;
  stopped: boolean;
}

export interface StreamState {
  readonly selection: PinnedSelection;
  readonly projectProgress: (text: string, complete?: boolean) => boolean;
  readonly onToolInput: ((text: string) => void) | undefined;
  readonly events: BedrockConverseRawEvent[];
  readonly blocks: Map<number, MutableBlock>;
  readonly toolIds: Set<string>;
  textBytes: number;
  messageStart?: ControlObject;
  messageStop?: ControlObject;
  metadata?: ControlObject;
  secretObserved: boolean;
}

function pinSelection(selection: BedrockConverseSelection): PinnedSelection {
  if (selection === null || typeof selection !== "object") {
    throw new TypeError("provider selection is required");
  }
  const fields = selection as unknown as Record<string, unknown>;
  const keys = Reflect.ownKeys(fields);
  if (
    (Object.getPrototypeOf(selection) !== Object.prototype &&
      Object.getPrototypeOf(selection) !== null) ||
    keys.length !== 4 ||
    !["accountId", "apiKey", "region", "model"].every((key) => keys.includes(key))
  ) {
    throw new TypeError(
      "provider selection must explicitly identify account, key, region, and model",
    );
  }

  const accountId = text(ownData(fields, "accountId"), "account identity");
  const apiKey = text(ownData(fields, "apiKey"), "API key", 8_192);
  if (!/^[\x21-\x7e]+$/u.test(apiKey)) {
    throw new TypeError("API key must be a visible ASCII bearer value");
  }
  const region = text(ownData(fields, "region"), "region", MAX_REGION_LENGTH);
  if (
    !/^[a-z]{2,4}(?:-[a-z0-9]+)+-\d{1,2}$/u.test(region) ||
    /^(?:cn-|us-gov-|us-iso-|us-isob-|us-isof-|eu-isoe-)/u.test(region)
  ) {
    throw new TypeError("region must identify a commercial AWS region");
  }
  const model = text(ownData(fields, "model"), "model", MAX_MODEL_LENGTH);
  if (model === "." || model === ".." || !/^[A-Za-z0-9][A-Za-z0-9._:/+-]*$/u.test(model)) {
    throw new TypeError("model must be a single safe Bedrock model identifier");
  }
  if ([accountId, region, model].some((value) => reflectsSelectedCredential(value, apiKey))) {
    throw new TypeError("provider identity must not contain the API key");
  }
  return Object.freeze({ accountId, apiKey, region, model });
}

export function serializeBedrockConverseRequestBody(
  body: ControlObject,
  selection: Pick<BedrockConverseSelection, "apiKey">,
): string {
  const original = parseRpcEnvelope(
    encodeRpcNotification("provider.bedrock-converse.snapshot", body),
  );
  if (original.kind !== "notification" || !object(original.params)) {
    throw new TypeError("Converse request body must be a bounded JSON object");
  }
  const fields = original.params as ControlObject;
  const messages = fields["messages"];
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new TypeError("Converse request requires native messages");
  }
  const reserved = new Set([
    "accountid",
    "account_id",
    "apikey",
    "api_key",
    "authorization",
    "bearertoken",
    "model",
    "modelid",
    "model_id",
    "region",
    "stream",
    "x-api-key",
  ]);
  if (Object.keys(fields).some((key) => reserved.has(key.toLowerCase()))) {
    throw new TypeError(
      "model, region, and credential identity are selected outside the request body",
    );
  }
  if (payloadReflectsCredential(fields, selection.apiKey)) {
    throw new TypeError("Converse request must not contain the selected credential");
  }
  const result = JSON.stringify(fields);
  if (result === undefined) throw new TypeError("Converse request body must be JSON data");
  return result;
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

async function readStream(
  response: Response,
  state: StreamState,
  signal: AbortSignal | undefined,
): Promise<BedrockConverseResult> {
  const body = response.body;
  if (!body) return failure(state, "unknown", { kind: "protocol", reason: "missing-stream-body" });
  const reader = body.getReader();
  const prefix = new Uint8Array(12);
  let prefixBytes = 0;
  let frame: Uint8Array | undefined;
  let frameBytes = 0;
  let receivedBytes = 0;
  let ended = false;
  let terminal: BedrockConverseResult | undefined;
  const cancelOnAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", cancelOnAbort, { once: true });
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        ended = true;
        if (signal?.aborted) {
          return failure(state, "unknown", { kind: "cancelled", phase: "stream" });
        }
        if (frame !== undefined || prefixBytes > 0) {
          return failure(state, "unknown", {
            kind: "protocol",
            reason: "truncated-eventstream-frame",
          });
        }
        return terminal ?? success(state);
      }
      receivedBytes += next.value.byteLength;
      if (receivedBytes > MAX_STREAM_BYTES) protocolError("stream-limit-exceeded");
      let offset = 0;
      while (offset < next.value.byteLength) {
        if (terminal !== undefined) protocolError("data-after-terminal-event");
        if (frame === undefined) {
          const copied = Math.min(12 - prefixBytes, next.value.byteLength - offset);
          prefix.set(next.value.subarray(offset, offset + copied), prefixBytes);
          prefixBytes += copied;
          offset += copied;
          if (prefixBytes < 12) continue;
          const length = frameLength(prefix);
          frame = new Uint8Array(length);
          frame.set(prefix);
          frameBytes = prefix.byteLength;
        }
        const copied = Math.min(frame.byteLength - frameBytes, next.value.byteLength - offset);
        frame.set(next.value.subarray(offset, offset + copied), frameBytes);
        frameBytes += copied;
        offset += copied;
        if (frameBytes === frame.byteLength) {
          terminal = decodeFrame(state, frame);
          frame = undefined;
          frameBytes = 0;
          prefixBytes = 0;
        }
      }
      if (signal?.aborted) {
        return failure(state, "unknown", { kind: "cancelled", phase: "stream" });
      }
      if (terminal !== undefined) return terminal;
    }
  } catch (error) {
    if (error instanceof BedrockProtocolError) {
      return failure(state, "unknown", { kind: "protocol", reason: error.reason });
    }
    return failure(state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "stream",
    });
  } finally {
    signal?.removeEventListener("abort", cancelOnAbort);
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Internal native ConverseStream boundary; it never signs, retries, executes, persists, or falls back. */
export async function requestBedrockConverse(
  request: BedrockConverseRequest,
  fetcher: typeof fetch = fetch,
): Promise<BedrockConverseResult> {
  const selection = pinSelection(request.selection);
  const body = serializeBedrockConverseRequestBody(request.body, selection);
  const state: StreamState = {
    selection,
    projectProgress: createSafeProgress(selection.apiKey, request.onProgress),
    onToolInput: request.onToolInput,
    events: [],
    blocks: new Map(),
    toolIds: new Set(),
    textBytes: 0,
    secretObserved: false,
  };
  const signal = request.signal;
  if (signal?.aborted) {
    return failure(state, "cancelled", { kind: "cancelled-before-send" });
  }

  const endpoint = `https://bedrock-runtime.${selection.region}.amazonaws.com/model/${encodeURIComponent(selection.model)}/converse-stream`;
  let response: Response;
  try {
    response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        accept: "application/vnd.amazon.eventstream",
        authorization: `Bearer ${selection.apiKey}`,
        "content-type": "application/json",
      },
      body,
      redirect: "manual",
      ...(signal === undefined ? {} : { signal }),
    });
  } catch {
    return failure(state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "request",
    });
  }

  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await cancelBody(response);
    return failure(state, "rejected", { kind: "redirect", status: response.status });
  }
  if (!response.ok) {
    await cancelBody(response);
    if (response.status === 401 || response.status === 403) {
      return failure(state, "rejected", { kind: "unauthorized", status: response.status });
    }
    if (response.status === 429) {
      return failure(state, "rejected", { kind: "rate-limited", status: response.status });
    }
    if (response.status === 408 || response.status >= 500) {
      return failure(state, "unknown", { kind: "http", status: response.status });
    }
    return failure(state, "rejected", { kind: "http", status: response.status });
  }
  if (
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
    "application/vnd.amazon.eventstream"
  ) {
    await cancelBody(response);
    return failure(state, "unknown", { kind: "protocol", reason: "unexpected-content-type" });
  }
  if (signal?.aborted) {
    await cancelBody(response);
    return failure(state, "unknown", { kind: "cancelled", phase: "stream" });
  }
  return readStream(response, state, signal);
}
