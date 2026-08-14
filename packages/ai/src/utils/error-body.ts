import { createProviderDiagnostic, type ProviderDiagnostic } from "./diagnostics.ts";
import { classifyProviderError, type ProviderErrorClassification } from "./provider-error.ts";

/** Content-free view of an SDK failure. Remote bodies and messages never cross this boundary. */
export interface NormalizedProviderError {
  status?: number;
  classification: ProviderErrorClassification;
  diagnostic: ProviderDiagnostic;
}

type SdkErrorShape = {
  statusCode?: unknown;
  status?: unknown;
  $metadata?: { httpStatusCode?: unknown };
  $response?: { statusCode?: unknown };
};

/**
 * Read only scalar HTTP status fields. Do not inspect SDK messages, bodies, or
 * serialized thrown values: each can contain provider request or response data.
 */
export function normalizeProviderError(error: unknown): NormalizedProviderError {
  const status = extractStatus(error);
  return {
    ...(status === undefined ? {} : { status }),
    classification: classifyProviderError(status === undefined ? { transport: true } : { status }),
    diagnostic: createProviderDiagnostic(status === undefined ? "transport" : "response", {
      status,
    }),
  };
}

function extractStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || Array.isArray(error)) return undefined;
  const sdkError = error as SdkErrorShape;
  return firstHttpStatus(
    sdkError.statusCode,
    sdkError.status,
    sdkError.$metadata?.httpStatusCode,
    sdkError.$response?.statusCode,
  );
}

function firstHttpStatus(...values: readonly unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 100 && value <= 599)
      return value;
  }
  return undefined;
}

const SAFE_PROVIDER_ID = /^[a-z0-9][a-z0-9._/-]{0,63}$/iu;

function providerRemedy(status: number | undefined, providerId?: string): string {
  if (status === undefined)
    return "check the network and proxy settings, then retry or choose another provider";
  if (status === 401)
    return providerId === undefined
      ? "sign in again, update the API key, or check model access"
      : `run /login ${providerId} or update its API key`;
  if (status === 403) return "check that this account can use the selected model";
  if (status === 407) return "check the proxy credentials and network settings, then retry";
  if (status === 408) return "check the network and proxy settings, then retry";
  if (status === 429) return "wait for the rate-limit reset or choose another available model";
  if (status === 404) return "check the model name and provider endpoint, then retry";
  if (status >= 500) return "retry shortly or choose another available provider";
  if (status >= 400) return "check the selected model and provider settings, then retry";
  return "retry the request or choose another available provider";
}

function providerReason(status: number | undefined): string {
  if (status === undefined) return "network request failed";
  if (status === 401) return "authentication failed";
  if (status === 403) return "access denied";
  if (status === 407) return "proxy authentication failed";
  if (status === 408) return "request timed out";
  if (status === 429) return "rate limit reached";
  if (status === 404) return "model or endpoint not found";
  if (status >= 500) return "provider unavailable";
  if (status >= 400) return "provider rejected the request";
  return "provider request failed";
}

/** Stable native-provider diagnostic. Context is local metadata, never remote content. */
export function formatProviderError(
  norm: NormalizedProviderError,
  prefix?: string,
  providerId?: string,
): string {
  const status = norm.status === undefined ? "" : ` (${norm.status})`;
  const safeProvider =
    providerId !== undefined && SAFE_PROVIDER_ID.test(providerId) ? providerId : undefined;
  const context =
    prefix ?? (safeProvider === undefined ? "provider error" : `${safeProvider} error`);
  return `${context}: ${providerReason(norm.status)}${status} — ${providerRemedy(norm.status, safeProvider)}`;
}
