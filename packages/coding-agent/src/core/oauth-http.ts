/**
 * SyPi OAuth HTTP support. Provides the token-endpoint POST shared by the device and
 * authorization-code flows, plus the coercers both use to read the response.
 */

export class OAuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "OAuthError";
    this.code = code;
  }
}

/** Bound on every token-endpoint request, matching the extension-oauth-host
 *  precedent. A refresh runs under the per-provider credential modify lock, so
 *  an unbounded stall here would freeze every request for that provider. */
export const TOKEN_REQUEST_TIMEOUT_MS = 30_000;

export async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  form: Record<string, string>,
  timeoutMs: number,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new OAuthError("timeout", `token request timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
  });
  try {
    const response = await Promise.race([
      fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
        signal: controller.signal,
      }),
      timeout,
    ]);
    // The body read races the same deadline: headers arriving on time must not
    // exempt a body that then trickles or stalls.
    const body: unknown = await Promise.race([response.json().catch(() => ({})), timeout]);
    return {
      status: response.status,
      body: typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {},
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function str(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

export function num(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" ? value : undefined;
}
