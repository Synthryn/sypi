import type { PrivateRuntimeProvider } from "../service/application/types.ts";

/** Anthropic's own host answers this path to anyone; Claude Code probes it for the same reason. */
export const ANTHROPIC_PREWARM_URL = "https://api.anthropic.com/api/hello";
/** Idle pooled sockets outlive this by minutes, so a tighter cadence would only add requests. */
export const PREWARM_INTERVAL_MS = 30_000;
const PREWARM_TIMEOUT_MS = 10_000;

const prewarmedAt = new Map<string, number>();

/**
 * Opens, or keeps alive, the pooled connection to the provider's host so the next turn skips DNS, TCP
 * and TLS. Sends a `HEAD` with no headers at all through the process-wide fetch (the proxy setting
 * applies, the account's own fetcher and its credentials never do): nothing is billed and the host
 * answers 4xx. Only Anthropic's own endpoint is probed; their address is fixed, never taken from
 * a setting. Throttled per host, best effort: a failure is silent and the real request reports its own.
 */
export async function prewarmConnection(
  provider: PrivateRuntimeProvider,
  send: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<void> {
  // Gateways and custom endpoints also speak Messages but are the user's route: only the direct API key
  // and the subscription (provider id "anthropic", endpoint api.anthropic.com) are probed.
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
