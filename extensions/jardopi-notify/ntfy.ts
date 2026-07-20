/**
 * jardopi-notify/ntfy — the optional phone-push path, a single plain HTTPS POST.
 *
 * ntfy (https://ntfy.sh) delivers a push by POSTing the message body to
 * `<server>/<topic>`, with the banner title and priority carried as headers.
 * This is OFF by default and only runs when the profile explicitly enables it
 * with a topic. Dependency-free (global `fetch`, injected for tests), bounded by
 * a timeout, and fail-quiet: any refusal or network error returns `false` and
 * never surfaces into the turn. Header values are pre-sanitized to a single line
 * by the caller, closing the CR/LF header-injection vector.
 *
 * The bearer token is a keyring secret (T-276), so it is passed in as an argument
 * — never read from the profile-backed `NtfyConfig`.
 */
import type { NtfyConfig } from "./config.ts";

/** The `fetch` surface this module needs; the global implementation by default. */
export type FetchLike = (
  input: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number }>;

/** ntfy topics are a short slug; reject anything else so it stays a safe path segment. */
const SAFE_TOPIC = /^[A-Za-z0-9_-]{1,64}$/;

/** Wall-clock ceiling for the push; a stuck POST never holds up the next turn. */
const NTFY_TIMEOUT_MS = 5000;

/** Build the POST URL, or undefined when the server/topic is unusable. */
export function ntfyUrl(config: NtfyConfig): string | undefined {
  if (!SAFE_TOPIC.test(config.topic)) return undefined;
  let base: URL;
  try {
    base = new URL(config.server);
  } catch {
    return undefined;
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") return undefined;
  const root = base.href.endsWith("/") ? base.href : `${base.href}/`;
  return `${root}${config.topic}`;
}

/** The headers for a push: sanitized title, optional priority, optional bearer. */
export function ntfyHeaders(
  config: NtfyConfig,
  title: string,
  token: string,
): Record<string, string> {
  const headers: Record<string, string> = { Title: title };
  if (config.priority !== "") headers["Priority"] = config.priority;
  if (token !== "") headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

/**
 * Fire one ntfy push. Returns true only on a 2xx. A disabled config, an unusable
 * server/topic, a non-2xx, or any thrown error all return false without
 * propagating — the push never breaks the turn.
 */
export async function sendNtfy(
  config: NtfyConfig,
  notification: { title: string; body: string },
  fetchImpl: FetchLike,
  token: string,
): Promise<boolean> {
  if (!config.enabled) return false;
  const url = ntfyUrl(config);
  if (url === undefined) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, NTFY_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: ntfyHeaders(config, notification.title, token),
      body: notification.body,
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    // Network failure, abort, or an offline phone — a push is best-effort.
    return false;
  } finally {
    clearTimeout(timer);
  }
}
