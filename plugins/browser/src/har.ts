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
/** Parameter names that carry a secret only in an address: a sign-in code, a short password, a session, a signature. */
const ADDRESS_SECRET =
  /^(?:assertion|code|code_verifier|jwt|key|nonce|otp|pass|passphrase|passwd|pwd|relaystate|samlrequest|samlresponse|sid|sig|state|ticket)$/iu;
/**
 * A token, such as a magic or reset link holds: a long mixed-case piece with digits, 32 or more
 * hex digits, or 24 or more letters and digits with four digits among them.
 */
const RANDOM =
  /^(?:(?=[^A-Z]*[A-Z])(?=[^a-z]*[a-z])(?=\D*\d)[\w~-]{24,}|[\dA-Fa-f]{32,}|(?=(?:[A-Za-z]*\d){4})[A-Za-z\d]{24,})$/u;
/** Where letters meet digits, which words and numbers joined into a title seldom do. */
const TURN = /(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/giu;
/** An id, not a token: a UUID names a thing far more often than it signs anyone in. */
const UUID =
  /^(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|[\dA-F]{8}(?:-[\dA-F]{4}){3}-[\dA-F]{12})$/u;
/** A file name, or a host name: its dots are no part of a token. */
const EXTENSION = /\.[a-z][a-z\d]{0,4}$/iu;
/** A token may be written in parts joined by dots, hyphens or underscores. */
function random(piece: string): boolean {
  if (EXTENSION.test(piece) || UUID.test(piece)) return false;
  const joined = piece.replaceAll(".", "");
  if (RANDOM.test(joined)) return true;
  const bare = joined.replaceAll(/[_~-]/gu, "");
  return (
    /^(?=(?:[a-z]*\d){4})[a-z\d]{24,}$/iu.test(bare) &&
    (joined.match(TURN)?.length ?? 0) >= Math.max(6, bare.length / 4)
  );
}
const USERINFO = /^([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/iu;
/** A `name=value`, or a piece without one that may be an encoded address itself. */
const PIECE = /((?:^|[?&#;])([^=&#?;\s]*)=)([^&#\s]+)|[^?&#;=/\s]+/gu;
/** Addresses inside addresses beyond this are no real traffic; the rest is hidden unread. */
const MAX_DEPTH = 20;
const redactor = new Redactor();
const secretParameter = (raw: string): boolean => {
  const [name = ""] = new URLSearchParams(`${raw}=`).keys();
  return SECRET_NAME.test(name) || ADDRESS_SECRET.test(name);
};
/** `value`, an address or any text that may hold one, without its secrets. */
const clean = (value: string, depth = 0): string =>
  redactor.forExport(
    value
      .replace(USERINFO, `$1${MASK}@`)
      .replace(PIECE, (piece: string, prefix?: string, name = "", inner = "") => {
        if (prefix === undefined) {
          if (random(piece)) return MASK;
          return piece.includes("%") ? cleanInner(piece, depth) : piece;
        }
        const lead = prefix.slice(0, prefix.length - name.length - 1);
        return `${lead}${name.includes("%") ? cleanInner(name, depth) : name}=${secretParameter(name) ? MASK : cleanInner(inner, depth)}`;
      }),
  );
/** A piece of an address, which may itself be one, encoded once or more. */
function cleanInner(value: string, depth: number): string {
  if (depth >= MAX_DEPTH) return MASK;
  // Unlike decodeURIComponent, this never throws on a broken escape.
  const whole = value.replaceAll("+", "%2B").replaceAll("&", "%26");
  const decoded = new URLSearchParams(`v=${whole}`).get("v") ?? "";
  if (decoded === value) return clean(value, depth + 1);
  const cleaned = cleanInner(decoded, depth + 1);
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
          // The redactor can mask so much of an address that it no longer parses.
          const base = "http://invalid.local/";
          const query = URL.canParse(address, base) ? [...new URL(address, base).searchParams] : [];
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
              queryString: query.map(([name, value]) => ({ name, value })),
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
