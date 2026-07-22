/**
 * jardopi-netpeek/redact — scrub captured traffic BEFORE it reaches model
 * context. Network traffic carries the highest-value secrets on the machine
 * (session cookies, bearer tokens, API keys), so this is the security boundary
 * the ticket calls out: nothing here is optional.
 *
 * Two layers, defence in depth:
 *   1. Name-based stripping (this module) — headers and URL query params whose
 *      NAME is credential-shaped (Cookie, Authorization, X-Api-Key, ?token=…)
 *      are replaced with a `[redacted]` marker. This is essential because a
 *      session cookie is often LOW entropy and its header name is not a
 *      `key=value` assignment, so a generic secret scanner misses it.
 *   2. Value-based masking — every remaining body / header value / URL runs
 *      through jardopi-core's `maskContent` (the same shape-preserving,
 *      deterministic masking the `jardopi-redact` extension is built on), which
 *      catches provider-prefixed tokens and JWTs embedded anywhere.
 *
 * When the `jardopi-redact` extension is also installed, its `tool_result`
 * hook re-scans this tool's output session-wide (its entropy + recurrence
 * passes) — a third, host-level layer. netpeek never imports it (L1): the two
 * share only jardopi-core's primitives.
 */
import { maskContent } from "../../core/secrets.ts";
import type { NetworkEntry } from "./capture.ts";

/** Marker shown in place of a stripped credential — unmistakably synthetic. */
export const REDACTED = "[redacted]";

/** Header names (lower-cased) whose VALUE is always a credential. */
const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "www-authenticate",
  "proxy-authenticate",
  "x-api-key",
  "api-key",
  "apikey",
  "x-auth-token",
  "x-access-token",
  "x-session-token",
  "x-csrf-token",
  "x-xsrf-token",
  "x-amz-security-token",
  "x-goog-api-key",
  "x-goog-iam-authorization-token",
  "x-secret",
]);

/** URL query-param names (lower-cased) whose VALUE is always a credential. */
const SENSITIVE_QUERY = new Set([
  "access_token",
  "id_token",
  "refresh_token",
  "token",
  "auth",
  "api_key",
  "apikey",
  "key",
  "client_secret",
  "password",
  "secret",
  "sig",
  "signature",
]);

/** Mask provider-prefixed tokens / JWTs embedded anywhere in a text blob. */
export function redactBody(text: string): string {
  return maskContent(text).masked;
}

/**
 * Redact one header map: sensitive-by-name values become `[redacted]`; every
 * other value is still swept for embedded provider tokens.
 */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    out[name] = SENSITIVE_HEADERS.has(name.toLowerCase()) ? REDACTED : redactBody(value);
  }
  return out;
}

/**
 * Redact a URL OR a bare path+query: sensitive-by-name query values become
 * `[redacted]`; the result is also swept for provider tokens. A relative input
 * (the `list` table's `path`) is parsed against a dummy base and re-emitted
 * without it, so `?token=…` is redacted there too. Truly unparseable input
 * falls back to the text sweep so nothing leaks through malformed input.
 */
export function redactUrl(url: string): string {
  let parsed: URL;
  let relative = false;
  try {
    parsed = new URL(url);
  } catch {
    try {
      parsed = new URL(url, "http://netpeek.invalid");
      relative = true;
    } catch {
      return redactBody(url);
    }
  }
  // Collect names first, then set — mutating searchParams while iterating its
  // live key view is fragile.
  const sensitive: string[] = [];
  parsed.searchParams.forEach((_value, name) => {
    if (SENSITIVE_QUERY.has(name.toLowerCase())) sensitive.push(name);
  });
  for (const name of sensitive) parsed.searchParams.set(name, REDACTED);
  const out = relative ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.toString();
  return redactBody(out);
}

/**
 * A fully credential-scrubbed copy of an entry: URL, both header maps, and both
 * bodies redacted. Every formatter starts here, so no code path can emit a raw
 * credential.
 */
export function redactEntry(entry: NetworkEntry): NetworkEntry {
  const safe: NetworkEntry = {
    id: entry.id,
    clientKey: entry.clientKey,
    requestId: entry.requestId,
    method: entry.method,
    url: redactUrl(entry.url),
    host: entry.host,
    path: redactUrl(entry.path),
    requestHeaders: redactHeaders(entry.requestHeaders),
    responseHeaders: redactHeaders(entry.responseHeaders),
  };
  if (entry.status !== undefined) safe.status = entry.status;
  if (entry.mimeType !== undefined) safe.mimeType = entry.mimeType;
  if (entry.size !== undefined) safe.size = entry.size;
  if (entry.requestBody !== undefined) safe.requestBody = redactBody(entry.requestBody);
  if (entry.responseBody !== undefined) safe.responseBody = redactBody(entry.responseBody);
  if (entry.failed !== undefined) safe.failed = entry.failed;
  return safe;
}

/** Wrap a string in single quotes for a POSIX shell, escaping embedded quotes. */
function shellQuote(value: string): string {
  return `'${value.split("'").join(`'\\''`)}'`;
}

/**
 * Build a reproducible cURL for an entry. Credentials are redacted first (the
 * command stays STRUCTURALLY complete — method, URL, every header, body — with
 * only credential VALUES masked), because the model must never receive a live
 * cookie or bearer, even inside a runnable command. `Host` is dropped (cURL
 * derives it from the URL); CDP pseudo-headers (`:method`, …) are skipped.
 */
export function curlFor(entry: NetworkEntry): string {
  const safe = redactEntry(entry);
  const parts: string[] = ["curl"];
  if (safe.method.toUpperCase() !== "GET") parts.push("-X", safe.method.toUpperCase());
  parts.push(shellQuote(safe.url));
  for (const [name, value] of Object.entries(safe.requestHeaders)) {
    if (name.startsWith(":") || name.toLowerCase() === "host") continue;
    parts.push("-H", shellQuote(`${name}: ${value}`));
  }
  if (safe.requestBody !== undefined && safe.requestBody !== "") {
    parts.push("--data-raw", shellQuote(safe.requestBody));
  }
  // One flag pair per continued line so a long command stays readable.
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? "";
    if (i === 0) out.push(part);
    else if (part === "-H" || part === "-X" || part === "--data-raw") out.push(` \\\n  ${part}`);
    else out.push(` ${part}`);
  }
  return out.join("");
}
