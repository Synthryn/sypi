import { Redactor, SECRET_NAME } from "@synthryn/sypi/sdk/redaction";
import type { Cdp } from "./cdp.ts";

type Params = Record<string, unknown>;
interface Entry {
  requestId: string;
  started: number;
  wallTime: number;
  request: { url: string; method: string; headers: Record<string, string> };
  response?: {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    mimeType: string;
    protocol: string;
    redirect: string;
  };
  ended?: number;
  size: number;
  failure?: string;
}
const MASK = "[redacted]";
/** Parameter names that carry a secret only in an address: a sign-in code, a session, a signature. */
const ADDRESS_SECRET = /^(?:code|key|sid|sig|ticket)$/iu;
const USERINFO = /^([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/iu;
const PARAMETER = /((?:^|[?&#])([^=&#?\s]*)=)([^&#\s]+)/gu;
const redactor = new Redactor();
const secretParameter = (raw: string): boolean => {
  const [name = ""] = new URLSearchParams(`${raw}=`).keys();
  return SECRET_NAME.test(name) || ADDRESS_SECRET.test(name);
};
/** `value`, an address or any text that may hold one, without its secrets. */
const clean = (value: string): string =>
  redactor.forExport(
    value
      .replace(USERINFO, `$1${MASK}@`)
      .replace(
        PARAMETER,
        (_match, prefix: string, name: string, inner: string) =>
          prefix + (secretParameter(name) ? MASK : cleanInner(inner)),
      ),
  );
/** A parameter's value, which may itself be an address, encoded once or more. */
function cleanInner(value: string): string {
  // Unlike decodeURIComponent, this never throws on a broken escape.
  const decoded = new URLSearchParams(`v=${value.replaceAll("+", "%2B")}`).get("v") ?? "";
  if (decoded === value) return clean(value);
  const cleaned = cleanInner(decoded);
  return cleaned === decoded ? value : encodeURIComponent(cleaned);
}
const MAX_ENTRIES = 2000;
const headers = (value: unknown) =>
  Object.entries((value ?? {}) as Record<string, unknown>).map(([name, v]) => ({
    name,
    value: SECRET_NAME.test(name) ? MASK : clean(String(v)),
  }));
const text = (value: unknown) => (typeof value === "string" ? value : "");
const record = (value: unknown) => (value && typeof value === "object" ? (value as Params) : {});

/** Collects one visit's network events; bodies never enter the archive, and `build` hides secrets. */
export class HarRecorder {
  private entries: Entry[] = [];
  private readonly open = new Map<string, Entry>();
  attach(cdp: Cdp, sessionId: string): void {
    const own = (handler: (params: Params) => void) => (params: Params, session?: string) => {
      if (session === sessionId) handler(params);
    };
    cdp.on(
      "Network.requestWillBeSent",
      own((p) => this.requested(p)),
    );
    cdp.on(
      "Network.responseReceived",
      own((p) => this.responded(p)),
    );
    cdp.on(
      "Network.loadingFinished",
      own((p) => this.finished(p, undefined)),
    );
    cdp.on(
      "Network.loadingFailed",
      own((p) => this.finished(p, text(p["errorText"]) || "failed")),
    );
  }
  reset(): void {
    this.entries = [];
    this.open.clear();
  }
  private requested(p: Params): void {
    const request = record(p["request"]);
    const redirect = record(p["redirectResponse"]);
    const requestId = text(p["requestId"]);
    const previous = this.open.get(requestId);
    if (previous && Object.keys(redirect).length > 0) {
      previous.response = this.responseOf(redirect, text(request["url"]));
      previous.ended = Number(p["timestamp"]);
      this.open.delete(requestId);
    }
    if (this.entries.length >= MAX_ENTRIES) return;
    const entry: Entry = {
      requestId,
      started: Number(p["timestamp"]),
      wallTime: Number(p["wallTime"]),
      request: {
        url: text(request["url"]),
        method: text(request["method"]) || "GET",
        headers: record(request["headers"]) as Record<string, string>,
      },
      size: 0,
    };
    this.entries.push(entry);
    this.open.set(requestId, entry);
  }
  private responseOf(response: Params, redirect = ""): NonNullable<Entry["response"]> {
    const headerMap = record(response["headers"]) as Record<string, string>;
    return {
      status: Number(response["status"]) || 0,
      statusText: text(response["statusText"]),
      headers: headerMap,
      mimeType: text(response["mimeType"]),
      protocol: text(response["protocol"]) || "unknown",
      redirect,
    };
  }
  private responded(p: Params): void {
    const entry = this.open.get(text(p["requestId"]));
    if (entry) entry.response = this.responseOf(record(p["response"]));
  }
  private finished(p: Params, failure: string | undefined): void {
    const entry = this.open.get(text(p["requestId"]));
    if (!entry) return;
    entry.ended = Number(p["timestamp"]);
    entry.size = Number(p["encodedDataLength"]) || 0;
    if (failure) entry.failure = failure;
    this.open.delete(entry.requestId);
  }
  get count(): number {
    return this.entries.length;
  }
  build(page: { url: string; title: string }, version: string): object {
    const first = this.entries[0];
    return {
      log: {
        version: "1.2",
        creator: { name: "sypi-browser", version },
        pages: [
          {
            startedDateTime: new Date((first?.wallTime ?? Date.now() / 1000) * 1000).toISOString(),
            id: "page_1",
            title: clean(page.title),
            pageTimings: {},
          },
        ],
        entries: this.entries.map((entry) => {
          const time =
            entry.ended === undefined ? 0 : Math.max(0, (entry.ended - entry.started) * 1000);
          const address = clean(entry.request.url);
          const url = new URL(address, "http://invalid.local/");
          return {
            pageref: "page_1",
            startedDateTime: new Date(entry.wallTime * 1000).toISOString(),
            time,
            request: {
              method: entry.request.method,
              url: address,
              httpVersion: entry.response?.protocol ?? "unknown",
              cookies: [],
              headers: headers(entry.request.headers),
              queryString: [...url.searchParams].map(([name, value]) => ({ name, value })),
              headersSize: -1,
              bodySize: -1,
            },
            response: {
              status: entry.response?.status ?? 0,
              statusText: entry.response?.statusText ?? entry.failure ?? "",
              httpVersion: entry.response?.protocol ?? "unknown",
              cookies: [],
              headers: headers(entry.response?.headers),
              content: { size: entry.size, mimeType: entry.response?.mimeType ?? "" },
              redirectURL: clean(entry.response?.redirect ?? ""),
              headersSize: -1,
              bodySize: entry.size,
            },
            cache: {},
            timings: { send: 0, wait: time, receive: 0 },
          };
        }),
      },
    };
  }
}
