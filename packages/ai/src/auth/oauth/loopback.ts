/**
 * Loopback guard shared by the local OAuth callback servers: the host
 * allowlist, the callback bind host, and the Host-header check every incoming
 * callback request must pass before its query parameters are trusted.
 */
import { getProviderEnvValue } from "../../utils/provider-env.ts";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

/** The host the callback server binds; only loopback hosts are accepted. */
export function getCallbackHost(): string {
  const host = getProviderEnvValue("SYPI_OAUTH_CALLBACK_HOST") || "127.0.0.1";
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `Unsupported OAuth callback host "${host}"; only loopback hosts (127.0.0.1, ::1, localhost) are allowed`,
    );
  }
  return host;
}

/** Bracket an IPv6 callback host so it can be embedded in a URL authority. */
export function formatCallbackHost(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}

/** True when an incoming request's Host header names a loopback host. */
export function isLoopbackRequestHost(requestHost: string | undefined): boolean {
  if (!requestHost) return false;
  try {
    return LOOPBACK_HOSTS.has(new URL(`http://${requestHost}`).hostname.replace(/^\[|\]$/g, ""));
  } catch {
    return false;
  }
}
