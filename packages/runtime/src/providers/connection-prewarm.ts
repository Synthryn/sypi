import type { PrivateRuntimeProvider } from "../service/application/types.ts";

/** Anthropic's own host answers this path without credentials. */
export const ANTHROPIC_PREWARM_URL = "https://api.anthropic.com/api/hello";
/** Idle pooled sockets outlive this by minutes, so a tighter cadence would only add requests. */
export const PREWARM_INTERVAL_MS = 30_000;
const PREWARM_TIMEOUT_MS = 10_000;

const prewarmedAt = new Map<string, number>();

/**
 * Opens or keeps alive the pooled connection so the next turn skips DNS, TCP and TLS. The `HEAD`
 * goes through the process-wide fetch (so the proxy setting applies) with no headers, never the
 * account's fetcher or credentials, and only to a fixed address. A failure is silent.
 */
export async function prewarmConnection(
  provider: PrivateRuntimeProvider,
  send: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<void> {
  // Gateways and custom endpoints also speak Messages, but they are the user's route.
  if (provider.kind !== "messages" || provider.providerId !== "anthropic") return;
  const host = new URL(ANTHROPIC_PREWARM_URL).origin;
  const last = prewarmedAt.get(host);
  if (last !== undefined && now() - last < PREWARM_INTERVAL_MS) return;
  prewarmedAt.set(host, now());
  try {
    const reply = await send(ANTHROPIC_PREWARM_URL, {
      method: "HEAD",
      headers: {},
      credentials: "omit",
      signal: AbortSignal.timeout(PREWARM_TIMEOUT_MS),
    });
    await reply.body?.cancel();
  } catch {
    // Best effort: the turn's own request surfaces any real connection problem.
  }
}

export function resetPrewarmForTesting(): void {
  prewarmedAt.clear();
}
