import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import { createSafeProgress, reflectsSelectedCredential } from "../_shared/safe-progress.ts";
import {
  ENCRYPTED_REASONING,
  MAX_STREAM_BYTES,
  ResponsesProtocolError,
  protocolError,
} from "./responses-protocol.ts";
import {
  boundedFrame,
  snapshotJson,
  validateMetaItems,
  validateMetaTools,
  validateXaiInput,
  validateXaiTools,
} from "./responses-request.ts";
import { SseParser, type StreamState, failureBase, processEvent } from "./responses-stream.ts";
import { object, text, cancelBody } from "../_shared/wire-values.ts";

const OPENAI_ENDPOINT = "https://api.openai.com/v1/responses";
/** V1 compaction endpoint of the OpenAI route; xai, azure, meta and the subscription backend have none. */
export const OPENAI_COMPACT_ENDPOINT = `${OPENAI_ENDPOINT}/compact`;
const XAI_ENDPOINT = "https://api.x.ai/v1/responses";
const META_ENDPOINT = "https://api.meta.ai/v1/responses";
const AZURE_RESOURCE_HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])\.openai\.azure\.com$/u;
export interface ResponsesSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly model: string;
  /** Omission preserves OpenAI Responses; alternate services must be explicit. */
  readonly service?: "openai" | "xai" | "meta" | "azure";
  readonly azureResourceHost?: string;
  readonly metaOptions?: MetaResponsesOptions;
}

type MetaReasoningEffort = "minimal" | "low" | "medium" | "high" | "xhigh";

export interface MetaResponsesOptions {
  readonly reasoning?: { readonly effort: MetaReasoningEffort };
  readonly maxOutputTokens?: number;
  readonly promptCacheRetention?: "in_memory" | "24h";
}

/** Exact Responses API body fields except the separately pinned model and stream flag. */
interface ResponsesRequest {
  readonly selection: ResponsesSelection;
  readonly body: ControlObject;
  readonly signal?: AbortSignal;
  readonly onProgress?: (text: string) => void;
  /** Fed the reasoning text so far, when the stream carries a reasoning summary. */
  readonly onReasoning?: (text: string) => void;
  /** Fed each piece of tool-call input as it streams in; never shown to the person. */
  readonly onToolInput?: (text: string) => void;
}

export interface ResponsesRawEvent {
  readonly type: string;
  readonly sseEvent: string | null;
  readonly id: string | null;
  /** Exact SSE data payload after the protocol's multi-line joining rule. */
  readonly data: string;
  /** Original SSE frame text, including its original line endings. */
  readonly raw: string;
  /** Parsed provider payload, retaining opaque fields alongside raw/data. */
  readonly payload: ControlObject;
}

export interface ResponsesToolCall {
  readonly itemId: string;
  readonly callId: string;
  readonly name: string;
  /** Final JSON object string, validated but never executed by this adapter. */
  readonly arguments: string;
  /** The arguments were not a JSON object: the text was dropped and the call must never run. */
  readonly unreadable?: true;
}

export type ResponsesError =
  | { readonly kind: "provider"; readonly code?: string; readonly message?: string }
  | { readonly kind: "provider-incomplete" }
  | {
      readonly kind: "unauthorized" | "rate-limited" | "http" | "redirect";
      readonly status: number;
    }
  | {
      readonly kind: "transport" | "protocol" | "cancelled" | "http";
      readonly phase?: "request" | "stream";
      readonly reason?: string;
      readonly status?: number;
    }
  | { readonly kind: "cancelled-before-send" };

export interface ResultBase {
  readonly provider: "openai-responses" | "xai-responses" | "meta-responses" | "azure-responses";
  readonly accountId: string;
  readonly model: string;
  readonly text: string;
  readonly toolCalls: readonly ResponsesToolCall[];
  readonly usage: ControlObject | null;
  readonly events: readonly ResponsesRawEvent[];
}

export type ResponsesResult =
  | (ResultBase & { readonly status: "completed" })
  | (ResultBase & {
      readonly status: "failed";
      readonly error: {
        readonly kind: "provider";
        readonly code?: string;
        readonly message?: string;
      };
    })
  | (ResultBase & {
      readonly status: "incomplete";
      readonly error: { readonly kind: "provider-incomplete" };
    })
  | (ResultBase & {
      readonly status: "rejected";
      readonly error: {
        readonly kind: "unauthorized" | "rate-limited" | "http" | "redirect";
        readonly status: number;
      };
    })
  | (ResultBase & {
      readonly status: "unknown";
      readonly error: {
        readonly kind: "transport" | "protocol" | "cancelled" | "http";
        readonly phase?: "request" | "stream";
        readonly reason?: string;
        readonly status?: number;
      };
    })
  | (ResultBase & {
      readonly status: "cancelled";
      readonly error: { readonly kind: "cancelled-before-send" };
    });

export interface PinnedSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly model: string;
  readonly service: "openai" | "xai" | "meta" | "azure";
  readonly azureResourceHost?: string;
  readonly metaOptions?: MetaResponsesOptions;
}

export interface ItemIdentity {
  readonly id: string;
  readonly type: string;
  readonly callId?: string;
  readonly name?: string;
  readonly initialArguments?: string;
}

export interface MutableToolCall {
  readonly identity: ItemIdentity;
  arguments: string;
  finalArguments?: string;
  done: boolean;
}

export function captureMetaResponsesOptions(value: unknown): MetaResponsesOptions | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Meta Responses options must be an object");
  }
  const fields = value as Record<string, unknown>;
  const keys = Reflect.ownKeys(fields);
  if (
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) ||
    keys.some(
      (key) =>
        typeof key !== "string" ||
        !["reasoning", "maxOutputTokens", "promptCacheRetention"].includes(key),
    )
  ) {
    throw new TypeError("Meta Responses options contain an unsupported setting");
  }
  const selected = (key: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(fields, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("Meta Responses options must contain data values");
    }
    return descriptor.value;
  };
  let reasoning: MetaResponsesOptions["reasoning"];
  if (keys.includes("reasoning")) {
    const rawReasoning = selected("reasoning");
    if (
      rawReasoning === null ||
      typeof rawReasoning !== "object" ||
      Array.isArray(rawReasoning) ||
      (Object.getPrototypeOf(rawReasoning) !== Object.prototype &&
        Object.getPrototypeOf(rawReasoning) !== null)
    ) {
      throw new TypeError("Meta Responses reasoning options must be an object");
    }
    const reasoningFields = rawReasoning as Record<string, unknown>;
    const reasoningKeys = Reflect.ownKeys(reasoningFields);
    const effortDescriptor = Object.getOwnPropertyDescriptor(reasoningFields, "effort");
    const effort = effortDescriptor?.value;
    if (
      reasoningKeys.length !== 1 ||
      reasoningKeys[0] !== "effort" ||
      !effortDescriptor?.enumerable ||
      !Object.hasOwn(effortDescriptor, "value") ||
      (effort !== "minimal" &&
        effort !== "low" &&
        effort !== "medium" &&
        effort !== "high" &&
        effort !== "xhigh")
    ) {
      throw new TypeError("Meta Responses reasoning effort is unsupported");
    }
    reasoning = Object.freeze({ effort });
  }
  let maxOutputTokens: number | undefined;
  if (keys.includes("maxOutputTokens")) {
    const selectedLimit = selected("maxOutputTokens");
    if (
      typeof selectedLimit !== "number" ||
      !Number.isSafeInteger(selectedLimit) ||
      selectedLimit < 16
    ) {
      throw new TypeError("Meta Responses maxOutputTokens must be a safe integer of at least 16");
    }
    maxOutputTokens = selectedLimit;
  }
  let promptCacheRetention: "in_memory" | "24h" | undefined;
  if (keys.includes("promptCacheRetention")) {
    const retention = selected("promptCacheRetention");
    if (retention !== "in_memory" && retention !== "24h") {
      throw new TypeError("Meta Responses promptCacheRetention is unsupported");
    }
    promptCacheRetention = retention;
  }
  return Object.freeze({
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(promptCacheRetention === undefined ? {} : { promptCacheRetention }),
  });
}

export function captureAzureResponsesResourceHost(value: unknown): string {
  if (typeof value !== "string" || !AZURE_RESOURCE_HOST_PATTERN.test(value)) {
    throw new TypeError(
      "Azure Responses resource host must be a canonical <resource>.openai.azure.com hostname",
    );
  }
  return value;
}

function pinSelection(selection: ResponsesSelection): PinnedSelection {
  if (selection === null || typeof selection !== "object")
    throw new TypeError("provider selection is required");
  const keys = Reflect.ownKeys(selection);
  if (
    (Object.getPrototypeOf(selection) !== Object.prototype &&
      Object.getPrototypeOf(selection) !== null) ||
    !["accountId", "apiKey", "model"].every((key) => keys.includes(key)) ||
    keys.some(
      (key) =>
        key !== "accountId" &&
        key !== "apiKey" &&
        key !== "model" &&
        key !== "service" &&
        key !== "azureResourceHost" &&
        key !== "metaOptions",
    )
  ) {
    throw new TypeError("provider selection must explicitly identify account, API key, and model");
  }
  const selected = (key: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(selection, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("provider selection must contain data values");
    }
    return descriptor.value;
  };
  const apiKey = text(selected("apiKey"), "API key", 8192);
  if (!/^[\x21-\x7e]+$/u.test(apiKey)) throw new TypeError("API key must be a bounded ASCII token");
  const service = keys.includes("service") ? selected("service") : "openai";
  if (service !== "openai" && service !== "xai" && service !== "meta" && service !== "azure") {
    throw new TypeError("Responses service is unsupported");
  }
  if (keys.includes("metaOptions") && service !== "meta") {
    throw new TypeError("Meta Responses options require the Meta service");
  }
  const metaOptions = captureMetaResponsesOptions(
    keys.includes("metaOptions") ? selected("metaOptions") : undefined,
  );
  const azureResourceHost = keys.includes("azureResourceHost")
    ? captureAzureResponsesResourceHost(selected("azureResourceHost"))
    : undefined;
  if ((service === "azure") !== (azureResourceHost !== undefined)) {
    throw new TypeError("Azure Responses requires its explicit resource host only");
  }
  if (azureResourceHost !== undefined && reflectsSelectedCredential(azureResourceHost, apiKey)) {
    throw new TypeError("Azure Responses resource host must not contain credential bytes");
  }
  const accountId = text(selected("accountId"), "account identity");
  const model = text(selected("model"), "model");
  if (reflectsSelectedCredential(accountId, apiKey) || reflectsSelectedCredential(model, apiKey)) {
    throw new TypeError("provider identity must not contain the API key");
  }
  return Object.freeze({
    accountId,
    apiKey,
    model,
    service,
    ...(azureResourceHost === undefined ? {} : { azureResourceHost }),
    ...(metaOptions === undefined ? {} : { metaOptions }),
  });
}

export function validateMetaResponsesInput(input: unknown): ControlValue[] | undefined {
  return validateMetaItems(input, { output: false, requireCallResults: true });
}

export function serializeResponsesRequestBody(
  body: ControlObject,
  selection: Pick<ResponsesSelection, "model" | "service" | "metaOptions">,
): string {
  const snapshot = snapshotJson(body);
  const fields = object(snapshot);
  if (!fields || !Object.hasOwn(fields, "input")) {
    throw new TypeError("Responses request requires canonical input");
  }
  if (
    ["model", "stream", "apiKey", "api_key", "accountId", "account_id"].some((key) =>
      Object.hasOwn(fields, key),
    )
  ) {
    throw new TypeError(
      "model, stream, and credential identity are selected outside the request body",
    );
  }
  if (selection.service === "xai") {
    const allowed = new Set(["input", "instructions", "tools", "store", "include"]);
    if (Object.keys(fields).some((key) => !allowed.has(key))) {
      throw new TypeError("xAI Responses request contains an unsupported control");
    }
    validateXaiInput(fields["input"]);
    validateXaiTools(fields["tools"]);
    if (fields["instructions"] !== undefined && typeof fields["instructions"] !== "string") {
      throw new TypeError("xAI Responses instructions must be text");
    }
    if (fields["store"] !== undefined && fields["store"] !== false) {
      throw new TypeError("private xAI Responses requests require store:false");
    }
    const include = fields["include"];
    if (
      include !== undefined &&
      (!Array.isArray(include) || include.some((value) => value !== ENCRYPTED_REASONING))
    ) {
      throw new TypeError("xAI Responses include values are unsupported in this private path");
    }
    const selectedInclude = Array.isArray(include) ? include : [];
    const payload = Object.assign(Object.create(null), fields, {
      model: selection.model,
      stream: true,
      store: false,
      include: [...new Set([...selectedInclude, ENCRYPTED_REASONING])],
    }) as ControlObject;
    return boundedFrame(payload);
  }
  if (selection.service === "meta") {
    const allowed = new Set([
      "input",
      "instructions",
      "tools",
      "store",
      "include",
      "reasoning",
      "max_output_tokens",
      "prompt_cache_retention",
    ]);
    if (Object.keys(fields).some((key) => !allowed.has(key))) {
      throw new TypeError("Meta Responses request contains an unsupported control");
    }
    const normalizedInput = validateMetaResponsesInput(fields["input"]);
    if (normalizedInput !== undefined) fields["input"] = normalizedInput;
    validateMetaTools(fields["tools"]);
    if (fields["instructions"] !== undefined && typeof fields["instructions"] !== "string") {
      throw new TypeError("Meta Responses instructions must be text");
    }
    if (fields["store"] !== undefined && fields["store"] !== false) {
      throw new TypeError("stateless Meta Responses requests require store:false");
    }
    const include = fields["include"];
    if (
      include !== undefined &&
      (!Array.isArray(include) || include.some((value) => value !== ENCRYPTED_REASONING))
    ) {
      throw new TypeError("Meta Responses include values are unsupported in this private path");
    }
    const bodyOptions = captureMetaResponsesOptions({
      ...(fields["reasoning"] === undefined ? {} : { reasoning: fields["reasoning"] }),
      ...(fields["max_output_tokens"] === undefined
        ? {}
        : { maxOutputTokens: fields["max_output_tokens"] }),
      ...(fields["prompt_cache_retention"] === undefined
        ? {}
        : { promptCacheRetention: fields["prompt_cache_retention"] }),
    });
    if (JSON.stringify(bodyOptions ?? {}) !== JSON.stringify(selection.metaOptions ?? {})) {
      throw new TypeError("Meta Responses body settings do not match the selected profile");
    }
    const selectedInclude = Array.isArray(include) ? include : [];
    const payload = Object.assign(Object.create(null), fields, {
      model: selection.model,
      stream: true,
      store: false,
      include: [...new Set([...selectedInclude, ENCRYPTED_REASONING])],
    }) as ControlObject;
    return boundedFrame(payload);
  }
  const payload = Object.assign(Object.create(null), fields, {
    model: selection.model,
    stream: true,
  }) as ControlObject;
  // accountId stays as internal provenance; do not guess provider project-header semantics.
  return boundedFrame(payload);
}

export async function requestResponses(
  request: ResponsesRequest,
  fetcher: typeof fetch = fetch,
): Promise<ResponsesResult> {
  const selection = pinSelection(request.selection);
  const body = serializeResponsesRequestBody(request.body, selection);
  const signal = request.signal;
  const state: StreamState = {
    selection,
    projectProgress: createSafeProgress(selection.apiKey, request.onProgress),
    onReasoning: request.onReasoning,
    onToolInput: request.onToolInput,
    reasoning: new Map(),
    events: [],
    items: new Map(),
    doneItems: new Set(),
    calls: new Map(),
    textDeltas: new Map(),
    textDone: new Map(),
    textBytes: 0,
  };
  if (signal?.aborted) {
    return failureBase(selection, state, "cancelled", { kind: "cancelled-before-send" });
  }

  let response: Response;
  try {
    const endpoint =
      selection.service === "xai"
        ? XAI_ENDPOINT
        : selection.service === "meta"
          ? META_ENDPOINT
          : selection.service === "azure"
            ? `https://${captureAzureResponsesResourceHost(selection.azureResourceHost)}/openai/v1/responses`
            : OPENAI_ENDPOINT;
    response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        ...(selection.service === "azure"
          ? { "api-key": selection.apiKey }
          : { authorization: `Bearer ${selection.apiKey}` }),
        accept: "text/event-stream",
        "content-type": "application/json",
      },
      body,
      redirect: "manual",
      ...(signal === undefined ? {} : { signal }),
    });
  } catch {
    return failureBase(selection, state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "request",
    });
  }

  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await cancelBody(response);
    return failureBase(selection, state, "rejected", { kind: "redirect", status: response.status });
  }
  if (!response.ok) {
    await cancelBody(response);
    if (response.status === 401 || response.status === 403) {
      return failureBase(selection, state, "rejected", {
        kind: "unauthorized",
        status: response.status,
      });
    }
    if (response.status === 429) {
      return failureBase(selection, state, "rejected", {
        kind: "rate-limited",
        status: response.status,
      });
    }
    if (response.status === 408 || response.status >= 500) {
      return failureBase(selection, state, "unknown", { kind: "http", status: response.status });
    }
    return failureBase(selection, state, "rejected", { kind: "http", status: response.status });
  }
  if (
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
    "text/event-stream"
  ) {
    await cancelBody(response);
    return failureBase(selection, state, "unknown", {
      kind: "protocol",
      reason: "unexpected-content-type",
    });
  }
  if (!response.body) {
    return failureBase(selection, state, "unknown", {
      kind: "protocol",
      reason: "missing-stream-body",
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let terminal: ResponsesResult | undefined;
  let receivedBytes = 0;
  let ended = false;
  const parser = new SseParser({
    onEvent: (event) => {
      terminal = processEvent(state, event);
      return terminal !== undefined;
    },
  });

  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        ended = true;
        parser.feed(decoder.decode());
        parser.finish();
        return (
          terminal ??
          failureBase(selection, state, "unknown", { kind: "transport", phase: "stream" })
        );
      }
      receivedBytes += next.value.byteLength;
      if (receivedBytes > MAX_STREAM_BYTES) protocolError("stream-limit-exceeded");
      parser.feed(decoder.decode(next.value, { stream: true }));
      if (terminal) return terminal;
    }
  } catch (error) {
    if (error instanceof ResponsesProtocolError) {
      return failureBase(selection, state, "unknown", { kind: "protocol", reason: error.reason });
    }
    return failureBase(selection, state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "stream",
    });
  } finally {
    state.projectProgress.flush?.();
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
