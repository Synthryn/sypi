/**
 * Kiro hosts, request headers, error taxonomy and API-key region resolution. Everything that
 * decides where a Kiro call goes or how it authenticates lives here, so the chat stream and the
 * model listing route a credential identically.
 */

/** Kiro API keys are `ksk_…`; OAuth bearers never carry this prefix. */
export const KIRO_API_KEY_PREFIX = "ksk_";
/** Commercial regions probed when an API key has no pinned region. */
export const KIRO_BOOTSTRAP_REGIONS = ["us-east-1", "eu-central-1"] as const;

const REGION = /^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/;
const MANAGEMENT_TIMEOUT_MS = 10_000;
const MAX_ERROR_BYTES = 64 * 1024;
const MAX_JSON_BYTES = 4 * 1024 * 1024;

export type KiroOperation = "GenerateAssistantResponse" | "ListAvailableModels";

const TARGETS: Readonly<Record<KiroOperation, string>> = {
  GenerateAssistantResponse: "AmazonCodeWhispererStreamingService.GenerateAssistantResponse",
  ListAvailableModels: "KiroControlPlaneBearerService.ListAvailableModels",
};

export function isKiroRegion(value: unknown): value is string {
  return typeof value === "string" && REGION.test(value);
}

export function kiroRuntimeUrl(region: string): string {
  if (!isKiroRegion(region))
    throw new KiroError("request", `Invalid Kiro region: ${String(region)}`);
  return `https://runtime.${region}.kiro.dev/`;
}

export function kiroManagementUrl(region: string): string {
  if (!isKiroRegion(region))
    throw new KiroError("request", `Invalid Kiro region: ${String(region)}`);
  return `https://management.${region}.kiro.dev/`;
}

/** Bearer headers for one AWS JSON 1.0 call. A `ksk_` key also needs `tokentype: API_KEY`. */
export function kiroHeaders(
  operation: KiroOperation,
  token: string,
  attempt = { attempt: 1, maxAttempts: 1 },
): Record<string, string> {
  return {
    "content-type": "application/x-amz-json-1.0",
    "x-amz-target": TARGETS[operation],
    "x-amzn-codewhisperer-optout": "true",
    authorization: `Bearer ${token}`,
    ...(token.startsWith(KIRO_API_KEY_PREFIX) ? { tokentype: "API_KEY" } : {}),
    "amz-sdk-request": `attempt=${attempt.attempt}; max=${attempt.maxAttempts}`,
    "amz-sdk-invocation-id": crypto.randomUUID(),
    accept: "*/*",
  };
}

export type KiroErrorKind =
  | "auth"
  | "rate-limit"
  | "server"
  | "context-overflow"
  | "request"
  | "region"
  | "stream";

/** A failed Kiro call, classified so callers choose between re-login, backoff and retry. */
export class KiroError extends Error {
  readonly kind: KiroErrorKind;
  readonly status: number | undefined;
  readonly code: string | undefined;

  constructor(kind: KiroErrorKind, message: string, status?: number, code?: string) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.name = "KiroError";
  }
}

const THROTTLE_CODES: Readonly<Record<string, true>> = {
  throttlingerror: true,
  throttlingexception: true,
  toomanyrequestsexception: true,
};
const OVERFLOW_REASON = "CONTENT_LENGTH_EXCEEDS_THRESHOLD";
const OVERFLOW_TEXT = "Input is too long.";

export function kiroErrorKind(status: number | undefined, code?: string): KiroErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429 || (code !== undefined && THROTTLE_CODES[code.toLowerCase()] === true)) {
    return "rate-limit";
  }
  if (status === 413) return "context-overflow";
  if (status !== undefined && (status === 408 || status >= 500)) return "server";
  return "request";
}

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value : undefined;

/** Classify a non-2xx response body (AWS JSON error shape) without echoing credentials. */
export function kiroErrorFromBody(status: number, bodyText: string): KiroError {
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>;
    }
  } catch {
    // A non-JSON body still classifies by status.
  }
  const code = str(payload["__type"] ?? payload["code"])
    ?.split("#")
    .at(-1);
  const detail = str(payload["message"]) ?? str(payload["reason"]);
  const message = `Kiro HTTP ${status}${code ? ` ${code}` : ""}${detail ? `: ${detail}` : ""}`;
  const overflow = payload["reason"] === OVERFLOW_REASON || bodyText.includes(OVERFLOW_TEXT);
  return new KiroError(
    overflow ? "context-overflow" : kiroErrorKind(status, code),
    message,
    status,
    code,
  );
}

async function boundedText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new KiroError("request", "Kiro response exceeds its size limit");
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Read a failed response into a classified error. */
export async function kiroResponseError(response: Response): Promise<KiroError> {
  return kiroErrorFromBody(response.status, await boundedText(response, MAX_ERROR_BYTES));
}

export interface ManagementCall {
  readonly region: string;
  readonly token: string;
  readonly body: Record<string, unknown>;
  readonly fetcher: typeof fetch;
  readonly signal?: AbortSignal | undefined;
}

/** One `ListAvailableModels` POST to the region's management host; returns the parsed JSON. */
export async function kiroListModelsPage(call: ManagementCall): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(MANAGEMENT_TIMEOUT_MS);
  const response = await call.fetcher(kiroManagementUrl(call.region), {
    method: "POST",
    headers: kiroHeaders("ListAvailableModels", call.token),
    body: JSON.stringify(call.body),
    redirect: "error",
    signal: call.signal ? AbortSignal.any([call.signal, timeout]) : timeout,
  });
  if (!response.ok) throw await kiroResponseError(response);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await boundedText(response, MAX_JSON_BYTES));
  } catch (error) {
    if (error instanceof KiroError) throw error;
    throw new KiroError("request", "Kiro ListAvailableModels returned invalid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new KiroError("request", "Kiro ListAvailableModels returned an invalid response");
  }
  return parsed as Record<string, unknown>;
}

export const LIST_MODELS_BODY = { origin: "KIRO_CLI" } as const;

export interface RegionResolution {
  readonly region: string;
  /** The first models page when resolution had to probe, so listing need not repeat it. */
  readonly firstPage?: Record<string, unknown>;
}

/**
 * The region an API key routes to: `KIRO_API_REGION` when set, otherwise the one bootstrap region
 * whose `ListAvailableModels` accepts the key. Zero or several answers is an error, never a guess.
 */
export async function resolveKiroApiKeyRegion(input: {
  readonly token: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetcher: typeof fetch;
  readonly signal?: AbortSignal | undefined;
}): Promise<RegionResolution> {
  const pinned = (input.env ?? process.env)["KIRO_API_REGION"];
  if (pinned !== undefined && pinned !== "") {
    if (!isKiroRegion(pinned)) {
      throw new KiroError("region", "KIRO_API_REGION is not a valid AWS region");
    }
    return { region: pinned };
  }
  const results = await Promise.allSettled(
    KIRO_BOOTSTRAP_REGIONS.map(async (region) => ({
      region,
      firstPage: await kiroListModelsPage({
        region,
        token: input.token,
        body: LIST_MODELS_BODY,
        fetcher: input.fetcher,
        signal: input.signal,
      }),
    })),
  );
  input.signal?.throwIfAborted();
  const hits = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  const [hit] = hits;
  if (hits.length === 1 && hit) return hit;
  throw new KiroError(
    "region",
    hits.length === 0
      ? "No Kiro region accepted the API key; set KIRO_API_REGION"
      : "The Kiro API key works in several regions; set KIRO_API_REGION",
  );
}
