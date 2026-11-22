import { DEFAULT_MASK, redactStructured } from "../../redaction/structured.ts";
import type { Har, HarBody, HarEntry, HarHeader } from "./parse.ts";

export interface HarFilter {
  readonly url?: string;
  readonly method?: string;
  /** Exact code (`404`) or class (`4xx`). */
  readonly status?: string;
  /** Substring of the response mime type. */
  readonly mime?: string;
}

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;
export const DEFAULT_BODY_BYTES = 8 * 1024;
export const MAX_BODY_BYTES = 64 * 1024;

/** Header and cookie names whose value is a credential whatever it looks like. */
const SECRET_NAME =
  /auth|cookie|token|secret|api[-_]?key|password|passwd|session|csrf|xsrf|signature/iu;
const TEXTUAL =
  /^text\/|json|xml|javascript|ecmascript|html|x-www-form-urlencoded|graphql|svg|yaml/iu;

/** Hides secrets in text shown to the model; the runtime's configured patterns run after the built-in ones. */
export type HarRedact = (text: string) => string;

export const builtinRedact: HarRedact = (value) => redactStructured(value).value;

const statusMatches = (filter: string, status: number): boolean =>
  /^\dxx$/iu.test(filter) ? String(status).startsWith(filter[0] ?? "") : String(status) === filter;

export function matchEntries(har: Har, filter: HarFilter): HarEntry[] {
  const url = filter.url?.toLowerCase();
  const mime = filter.mime?.toLowerCase();
  return har.entries.filter(
    (entry) =>
      (url === undefined || entry.url.toLowerCase().includes(url)) &&
      (filter.method === undefined || entry.method === filter.method.toUpperCase()) &&
      (filter.status === undefined || statusMatches(filter.status, entry.status)) &&
      (mime === undefined || entry.mime.toLowerCase().includes(mime)),
  );
}

export function listEntries(
  har: Har,
  filter: HarFilter,
  limit: number,
  redact: HarRedact,
): Record<string, unknown> {
  const matched = matchEntries(har, filter);
  const cap = Math.min(Math.max(1, limit), MAX_LIST_LIMIT);
  return {
    total: har.entries.length,
    matched: matched.length,
    shown: Math.min(matched.length, cap),
    entries: matched.slice(0, cap).map((entry) => ({
      index: entry.index,
      method: entry.method,
      url: redact(entry.url),
      status: entry.status,
      mime: entry.mime,
      ms: Math.round(entry.timeMs),
      size: entry.responseBody.size ?? null,
    })),
  };
}

const headerView = (headers: readonly HarHeader[], redact: HarRedact) =>
  headers.map(({ name, value }) => ({
    name,
    value: SECRET_NAME.test(name) ? DEFAULT_MASK : redact(value),
  }));
const cookieView = (cookies: readonly HarHeader[]) =>
  cookies.map(({ name }) => ({ name, value: DEFAULT_MASK }));

/** Body text within `maxBytes`, base64 decoded when the type is textual; binary bodies are described, not shown. */
function bodyView(part: HarBody | undefined, maxBytes: number, redact: HarRedact) {
  if (!part) return null;
  const base = { mime: part.mime, size: part.size ?? null };
  if (part.text === undefined) return { ...base, omitted: "the capture holds no body" };
  if (!TEXTUAL.test(part.mime)) return { ...base, omitted: "not a text type" };
  const raw = part.encoded ? Buffer.from(part.text, "base64") : Buffer.from(part.text, "utf8");
  if (part.encoded && raw.includes(0)) return { ...base, omitted: "binary content" };
  const cut = raw.subarray(0, maxBytes);
  let shown = new TextDecoder("utf-8").decode(cut);
  if (cut.length < raw.length && shown.endsWith("\uFFFD")) shown = shown.slice(0, -1);
  return { ...base, text: redact(shown), truncated: cut.length < raw.length };
}

export type HarPart = "request" | "response" | "both";

export function readEntry(
  har: Har,
  index: number,
  part: HarPart,
  maxBytes: number,
  redact: HarRedact,
): Record<string, unknown> | undefined {
  const entry = har.entries[index];
  if (!entry) return undefined;
  const cap = Math.min(Math.max(1, maxBytes), MAX_BODY_BYTES);
  return {
    index,
    method: entry.method,
    url: redact(entry.url),
    status: entry.status,
    startedAt: entry.startedAt,
    ...(part === "response"
      ? {}
      : {
          request: {
            headers: headerView(entry.requestHeaders, redact),
            cookies: cookieView(entry.requestCookies),
            body: bodyView(entry.requestBody, cap, redact),
          },
        }),
    ...(part === "request"
      ? {}
      : {
          response: {
            headers: headerView(entry.responseHeaders, redact),
            cookies: cookieView(entry.responseCookies),
            body: bodyView(entry.responseBody, cap, redact),
          },
        }),
  };
}

const PHASES = ["blocked", "dns", "connect", "ssl", "send", "wait", "receive"] as const;
const percentile = (sorted: readonly number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;

export function summariseTimings(
  har: Har,
  filter: HarFilter,
  redact: HarRedact,
): Record<string, unknown> {
  const matched = matchEntries(har, filter);
  const times = matched.map((entry) => entry.timeMs).toSorted((a, b) => a - b);
  const phases = Object.fromEntries(
    PHASES.map((phase) => [
      phase,
      Math.round(matched.reduce((sum, entry) => sum + (entry.timings[phase] ?? 0), 0)),
    ]),
  );
  return {
    matched: matched.length,
    totalMs: Math.round(times.reduce((sum, time) => sum + time, 0)),
    p50Ms: Math.round(percentile(times, 0.5)),
    p95Ms: Math.round(percentile(times, 0.95)),
    maxMs: Math.round(times.at(-1) ?? 0),
    phaseTotalsMs: phases,
    slowest: matched
      .toSorted((a, b) => b.timeMs - a.timeMs)
      .slice(0, 5)
      .map((entry) => ({
        index: entry.index,
        method: entry.method,
        url: redact(entry.url),
        status: entry.status,
        ms: Math.round(entry.timeMs),
      })),
  };
}
