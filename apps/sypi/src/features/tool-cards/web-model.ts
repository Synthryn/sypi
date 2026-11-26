export interface SearchHit {
  readonly title: string;
  readonly url: string;
  readonly text: string;
  /** The engine that found it, when the tool names one. */
  readonly engine: string;
}
export interface SearchOutput {
  readonly hits: readonly SearchHit[];
  readonly truncated: boolean;
}
export interface FetchOutput {
  readonly url: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly contentType: string;
  readonly status: number | undefined;
  /** Which bytes of a longer document this page holds; `undefined` for an unpaged result. */
  readonly page:
    | {
        readonly from: number;
        readonly to: number;
        readonly total: number;
        readonly next: number | undefined;
      }
    | undefined;
}

type Json = Record<string, unknown>;

const object = (value: unknown): Json | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;

/** The tool result as an object: the JSON itself, or JSON inside a `{ result: "<json>" }` envelope. */
function parse(output: string): Json | undefined {
  try {
    const value = object(JSON.parse(output));
    return typeof value?.["result"] === "string" ? parse(value["result"]) : value;
  } catch {
    return undefined;
  }
}

const string = (value: unknown): string => (typeof value === "string" ? value : "");

/** Results of a search tool; `undefined` when the output is not the tool's result (an error message, say). */
export function parseSearch(output: string): SearchOutput | undefined {
  const data = parse(output);
  const results = data?.["results"];
  if (data === undefined || !Array.isArray(results)) return undefined;
  return {
    hits: results.flatMap((item): SearchHit[] => {
      const hit = object(item);
      const url = string(hit?.["url"]);
      return hit === undefined || url === ""
        ? []
        : [
            {
              url,
              title: string(hit["title"]),
              text: string(hit["text"] ?? hit["snippet"] ?? hit["content"]),
              engine: string(hit["engine"]),
            },
          ];
    }),
    truncated: data["truncated"] === true,
  };
}

/** The page a fetch tool returned; `undefined` when the output is not the tool's result. */
export function parseFetch(output: string, fallbackUrl: string): FetchOutput | undefined {
  const data = parse(output);
  if (data === undefined || typeof data["text"] !== "string") return undefined;
  const status = data["statusCode"] ?? data["status"];
  const { offset, totalBytes, nextOffset } = data;
  const paged =
    typeof offset === "number" &&
    typeof totalBytes === "number" &&
    (offset > 0 || typeof nextOffset === "number");
  return {
    page: paged
      ? {
          from: offset,
          to: typeof nextOffset === "number" ? nextOffset : totalBytes,
          total: totalBytes,
          next: typeof nextOffset === "number" ? nextOffset : undefined,
        }
      : undefined,
    url: string(data["sourceUrl"] ?? data["url"]) || fallbackUrl,
    text: data["text"],
    truncated: data["truncated"] === true,
    contentType: string(data["contentType"]).split(";")[0]?.trim() ?? "",
    status: typeof status === "number" ? status : undefined,
  };
}

/** Bytes as `812 B`, `3.4 KiB` or `1.2 MiB`. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}
