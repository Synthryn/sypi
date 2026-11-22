/** One request/response pair of a HAR capture, reduced to what the query tool can show. */
export interface HarHeader {
  readonly name: string;
  readonly value: string;
}

export interface HarBody {
  readonly mime: string;
  /** Bytes the capture reports for the body, when it says. */
  readonly size: number | undefined;
  /** Text as stored; base64 when `encoded`. Absent when the capture left the body out. */
  readonly text: string | undefined;
  readonly encoded: boolean;
}

export interface HarEntry {
  readonly index: number;
  readonly startedAt: string;
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly mime: string;
  readonly timeMs: number;
  readonly requestHeaders: readonly HarHeader[];
  readonly requestCookies: readonly HarHeader[];
  readonly requestBody: HarBody | undefined;
  readonly responseHeaders: readonly HarHeader[];
  readonly responseCookies: readonly HarHeader[];
  readonly responseBody: HarBody;
  readonly timings: Readonly<Record<string, number>>;
}

export interface Har {
  readonly entries: readonly HarEntry[];
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

function pairs(value: unknown): HarHeader[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const entry = record(item);
    return { name: text(entry["name"]), value: text(entry["value"]) };
  });
}

function body(value: unknown, mime: string): HarBody | undefined {
  const content = record(value);
  if (Object.keys(content).length === 0) return undefined;
  const raw = content["text"];
  const size = content["size"];
  return {
    mime: text(content["mimeType"]) || mime,
    size: typeof size === "number" && size >= 0 ? size : undefined,
    text: typeof raw === "string" ? raw : undefined,
    encoded: content["encoding"] === "base64",
  };
}

/** The entries of a HAR 1.2 document, or the reason the text is not one. */
export function parseHar(source: string): Har | string {
  let root: unknown;
  try {
    root = JSON.parse(source);
  } catch {
    return "not valid JSON";
  }
  const entries = record(record(root)["log"])["entries"];
  if (!Array.isArray(entries)) return "not a HAR capture: log.entries is missing";
  return {
    entries: entries.map((item, index): HarEntry => {
      const entry = record(item);
      const request = record(entry["request"]);
      const response = record(entry["response"]);
      const post = record(request["postData"]);
      const responseMime = text(record(response["content"])["mimeType"]);
      const timings = record(entry["timings"]);
      return {
        index,
        startedAt: text(entry["startedDateTime"]),
        method: text(request["method"]).toUpperCase(),
        url: text(request["url"]),
        status: num(response["status"]),
        mime: responseMime,
        timeMs: num(entry["time"]),
        requestHeaders: pairs(request["headers"]),
        requestCookies: pairs(request["cookies"]),
        requestBody:
          Object.keys(post).length === 0
            ? undefined
            : body({ mimeType: post["mimeType"], text: post["text"] }, text(post["mimeType"])),
        responseHeaders: pairs(response["headers"]),
        responseCookies: pairs(response["cookies"]),
        responseBody: body(response["content"], responseMime) ?? {
          mime: responseMime,
          size: undefined,
          text: undefined,
          encoded: false,
        },
        timings: Object.fromEntries(
          Object.entries(timings)
            .filter(([, value]) => typeof value === "number")
            .map(([key, value]) => [key, Math.max(0, value as number)]),
        ),
      };
    }),
  };
}
