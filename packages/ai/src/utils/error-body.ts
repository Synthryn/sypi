import { createProviderDiagnostic, type ProviderDiagnostic } from "./diagnostics.ts";

/** Content-free view of an SDK failure. Remote bodies and messages never cross this boundary. */
export interface NormalizedProviderError {
  status?: number;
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

/** Stable native-provider diagnostic. Prefixes are local adapter names only. */
export function formatProviderError(norm: NormalizedProviderError, prefix?: string): string {
  const status = norm.status === undefined ? "" : ` (${norm.status})`;
  return `${prefix === undefined ? "" : `${prefix}: `}${norm.diagnostic.code}${status}`;
}
