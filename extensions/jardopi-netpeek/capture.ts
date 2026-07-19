/**
 * jardopi-netpeek/capture — the in-memory network buffer and the pure
 * formatters behind the `list` / `get` / `curl` ops.
 *
 * A `NetworkBuffer` folds CDP Network events (or HAR-imported entries) into one
 * `NetworkEntry` per request, keyed by a stable netpeek id (`n1`, `n2`, …). It
 * is L3-clean: purely in-memory, capped so a long session cannot grow without
 * bound (the 8GB-Mac-Mini ceiling), never written to disk or the repo. Every
 * formatter routes its output through `./redact.ts` first, so no captured
 * cookie/auth header/token reaches model context unmasked.
 */
import { curlFor, redactBody, redactEntry, redactUrl } from "./redact.ts";

/** One captured request/response pair. Optional fields are simply omitted until
 *  the corresponding CDP event arrives (exactOptionalPropertyTypes). */
export interface NetworkEntry {
  /** Stable netpeek id shown to the model (`n1`, `n2`, …). */
  id: string;
  /** Which attached client/session (or `"har"`) produced this — used to route
   *  a lazy `Network.getResponseBody` back to the right socket. */
  clientKey: string;
  /** The CDP requestId, needed to fetch the body live. */
  requestId: string;
  method: string;
  url: string;
  host: string;
  path: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  status?: number;
  mimeType?: string;
  /** Encoded response size in bytes (from loadingFinished / HAR content.size). */
  size?: number;
  /** Request body (CDP postData / HAR postData.text). */
  requestBody?: string;
  /** Response body, when already known (HAR import); live bodies are fetched
   *  lazily and cached here on first `get`. */
  responseBody?: string;
  /** loadingFailed errorText, if the request failed. */
  failed?: string;
}

/** Filters for the `list` op. All optional; matching is AND across those set. */
export interface ListFilter {
  method?: string;
  host?: string;
  path?: string;
  status?: number;
  limit?: number;
}

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_LIST_LIMIT = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Coerce a CDP/HAR headers object to a flat string→string map. */
export function toHeaderMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(value)) return out;
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === "string") out[key] = raw;
    else if (typeof raw === "number" || typeof raw === "boolean") out[key] = String(raw);
  }
  return out;
}

/** Split a URL into host + path+query for the compact list, tolerating junk. */
export function splitUrl(url: string): { host: string; path: string } {
  try {
    const parsed = new URL(url);
    return { host: parsed.host, path: `${parsed.pathname}${parsed.search}` };
  } catch {
    return { host: "", path: url };
  }
}

function humanSize(bytes: number | undefined): string {
  if (bytes === undefined) return "-";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

/**
 * The in-memory capture buffer. One instance lives in the extension's closure
 * for the session; `attach` and `har` feed it, the formatters read it.
 */
export class NetworkBuffer {
  private readonly entries = new Map<string, NetworkEntry>();
  /** CDP requestId → netpeek id, per client, so events correlate to entries. */
  private readonly byRequest = new Map<string, string>();
  private counter = 0;

  constructor(private readonly maxEntries: number = DEFAULT_MAX_ENTRIES) {}

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
    this.byRequest.clear();
    this.counter = 0;
  }

  /** All entries in capture order (oldest first). */
  all(): NetworkEntry[] {
    return [...this.entries.values()];
  }

  get(id: string): NetworkEntry | undefined {
    return this.entries.get(id);
  }

  /** Directly insert a fully-formed entry (HAR import path). */
  add(entry: NetworkEntry): void {
    this.entries.set(entry.id, entry);
    this.trim();
  }

  /** Mint the next netpeek id (`n1`, `n2`, …). */
  nextId(): string {
    this.counter += 1;
    return `n${this.counter}`;
  }

  /**
   * Fold one CDP Network event into the buffer. Unknown methods are ignored so
   * new CDP event types never break capture.
   */
  handle(clientKey: string, event: { method: string; params: Record<string, unknown> }): void {
    const { method, params } = event;
    const requestId = typeof params["requestId"] === "string" ? params["requestId"] : undefined;
    if (requestId === undefined) return;
    const key = `${clientKey}:${requestId}`;

    if (method === "Network.requestWillBeSent") {
      const request = isRecord(params["request"]) ? params["request"] : {};
      const url = typeof request["url"] === "string" ? request["url"] : "";
      const { host, path } = splitUrl(url);
      const id = this.nextId();
      const entry: NetworkEntry = {
        id,
        clientKey,
        requestId,
        method: typeof request["method"] === "string" ? request["method"] : "GET",
        url,
        host,
        path,
        requestHeaders: toHeaderMap(request["headers"]),
        responseHeaders: {},
      };
      if (typeof request["postData"] === "string") entry.requestBody = request["postData"];
      this.byRequest.set(key, id);
      this.entries.set(id, entry);
      this.trim();
      return;
    }

    const entry = this.lookup(key);
    if (entry === undefined) return;

    if (method === "Network.responseReceived") {
      const response = isRecord(params["response"]) ? params["response"] : {};
      if (typeof response["status"] === "number") entry.status = response["status"];
      if (typeof response["mimeType"] === "string") entry.mimeType = response["mimeType"];
      entry.responseHeaders = toHeaderMap(response["headers"]);
      return;
    }
    if (method === "Network.loadingFinished") {
      if (typeof params["encodedDataLength"] === "number") entry.size = params["encodedDataLength"];
      return;
    }
    if (method === "Network.loadingFailed") {
      entry.failed = typeof params["errorText"] === "string" ? params["errorText"] : "failed";
      return;
    }
  }

  private lookup(key: string): NetworkEntry | undefined {
    const id = this.byRequest.get(key);
    return id === undefined ? undefined : this.entries.get(id);
  }

  /** Drop oldest entries past the cap so memory stays bounded. */
  private trim(): void {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
      for (const [key, id] of this.byRequest) {
        if (id === oldest) this.byRequest.delete(key);
      }
    }
  }
}

function matches(entry: NetworkEntry, filter: ListFilter): boolean {
  if (filter.method !== undefined && entry.method.toUpperCase() !== filter.method.toUpperCase()) {
    return false;
  }
  if (filter.host !== undefined && !entry.host.toLowerCase().includes(filter.host.toLowerCase())) {
    return false;
  }
  if (filter.path !== undefined && !entry.path.toLowerCase().includes(filter.path.toLowerCase())) {
    return false;
  }
  if (filter.status !== undefined && entry.status !== filter.status) return false;
  return true;
}

/** Truncate a path for the compact table without hiding the meaningful tail. */
function clampPath(path: string, max = 48): string {
  if (path.length <= max) return path;
  return `${path.slice(0, max - 1)}…`;
}

/**
 * Compact filterable table — one row per matching request, newest first,
 * ~10 tokens/row: `id  method  status  size  host  path`. The path is scrubbed
 * of sensitive query params (`?token=…`) before display, so even this cheap
 * view never leaks a credential.
 */
export function formatList(entries: NetworkEntry[], filter: ListFilter): string {
  const limit = filter.limit ?? DEFAULT_LIST_LIMIT;
  const matched = entries.filter((entry) => matches(entry, filter));
  const shown = matched.slice(-limit).toReversed();
  if (shown.length === 0) {
    return entries.length === 0
      ? 'netpeek: no requests captured yet (run op:"attach" first, or op:"har" to import)'
      : "netpeek: no requests match the given filter";
  }
  const rows = shown.map((entry) => {
    const status = entry.failed !== undefined ? "ERR" : (entry.status?.toString() ?? "-");
    return [
      entry.id,
      entry.method,
      status,
      humanSize(entry.size),
      entry.host || "-",
      clampPath(redactUrl(entry.path)),
    ].join("  ");
  });
  const header = `${shown.length} of ${matched.length} request(s) — id method status size host path`;
  return [header, ...rows].join("\n");
}

/**
 * Full request + response for one entry, every credential redacted. `body` is
 * the already-fetched response body (live: via Network.getResponseBody; HAR:
 * inline), redacted here for embedded tokens.
 */
export function formatEntry(entry: NetworkEntry, body: string | undefined): string {
  const safe = redactEntry(entry);
  const lines: string[] = [`${safe.method} ${safe.url}`];
  if (safe.failed !== undefined) lines.push(`(failed: ${safe.failed})`);
  lines.push("", "request headers:");
  for (const [name, value] of Object.entries(safe.requestHeaders))
    lines.push(`  ${name}: ${value}`);
  if (safe.requestBody !== undefined && safe.requestBody !== "") {
    // Already redacted by redactEntry.
    lines.push("", "request body:", safe.requestBody);
  }
  const mime = safe.mimeType !== undefined ? ` ${safe.mimeType}` : "";
  lines.push("", `response: ${safe.status ?? "-"}${mime}`);
  lines.push("response headers:");
  for (const [name, value] of Object.entries(safe.responseHeaders)) {
    lines.push(`  ${name}: ${value}`);
  }
  // A live body arrives raw (fetched after redactEntry ran) so redact it here;
  // a HAR body is already on the entry and was redacted by redactEntry.
  const resolved = body !== undefined ? redactBody(body) : safe.responseBody;
  if (resolved !== undefined && resolved !== "") {
    lines.push("", "response body:", resolved);
  }
  return lines.join("\n");
}

/** A reproducible (credential-redacted) cURL for one entry. */
export function formatCurl(entry: NetworkEntry): string {
  return curlFor(entry);
}
