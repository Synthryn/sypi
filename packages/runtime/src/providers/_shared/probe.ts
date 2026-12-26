type ProbeFailureKind =
  | "auth"
  | "forbidden"
  | "payment"
  | "rate-limit"
  | "server"
  | "rejected"
  | "network"
  | "timeout"
  | "cancelled"
  | "malformed";

/** Carries a classification only; response bodies and credentials are never put in the message. */
export class ProviderProbeError extends Error {
  readonly kind: ProbeFailureKind;
  readonly status: number | undefined;
  /** Provider-stated wait before retrying (`retry-after`), when the failure is rate-limit. */
  readonly retryAfterMs: number | undefined;
  constructor(kind: ProbeFailureKind, status?: number, waitMs?: number) {
    super(
      kind === "timeout"
        ? "Request timed out"
        : `Provider request failed: ${kind}${status === undefined ? "" : ` (${status})`}`,
    );
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = waitMs;
  }
}

/** `retry-after` as delta-seconds or an HTTP date; undefined when absent or unusable. */
export function retryAfterMs(headers: Headers, now: number): number | undefined {
  const raw = headers.get("retry-after")?.trim();
  if (!raw) return undefined;
  const wait = /^\d+(?:\.\d+)?$/u.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - now;
  return Number.isFinite(wait) && wait >= 0 && wait <= 31_536_000_000 ? Math.ceil(wait) : undefined;
}

function classifyStatus(status: number): ProbeFailureKind {
  if (status === 401) return "auth";
  if (status === 403) return "forbidden";
  if (status === 402) return "payment";
  if (status === 429) return "rate-limit";
  return status === 408 || status >= 500 ? "server" : "rejected";
}

function classifyFailure(status: number, headers: Headers, now: number): ProviderProbeError {
  const kind = classifyStatus(status);
  return new ProviderProbeError(
    kind,
    status,
    kind === "rate-limit" ? retryAfterMs(headers, now) : undefined,
  );
}

/** One bounded JSON GET: no redirects, a deadline, a size cap, and caller cancellation. */
export async function probeJson(
  fetcher: typeof fetch,
  url: string,
  options: {
    headers: Record<string, string>;
    signal?: AbortSignal | undefined;
    timeoutMs?: number;
    maxBytes?: number;
    now?: number;
  },
): Promise<{ json: unknown; headers: Headers }> {
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? 10_000)])
    : AbortSignal.timeout(options.timeoutMs ?? 10_000);
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "GET",
      redirect: "manual",
      headers: options.headers,
      signal,
    });
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === "TimeoutError";
    throw new ProviderProbeError(
      options.signal?.aborted ? "cancelled" : timedOut ? "timeout" : "network",
    );
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw classifyFailure(response.status, response.headers, options.now ?? Date.now());
  }
  try {
    const text = await response.text();
    if (text.length > (options.maxBytes ?? 1_048_576)) throw new Error("size");
    return { json: JSON.parse(text) as unknown, headers: response.headers };
  } catch {
    throw new ProviderProbeError(options.signal?.aborted ? "cancelled" : "malformed");
  }
}
