export type Kind = "json" | "html" | "xml" | "text" | "empty" | "binary";
export type Tone = "success" | "warning" | "danger" | "info" | "neutral";

const STATUS: Readonly<Record<number, string>> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
  206: "Partial Content",
  301: "Moved Permanently",
  302: "Found",
  303: "See Other",
  304: "Not Modified",
  307: "Temporary Redirect",
  308: "Permanent Redirect",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  406: "Not Acceptable",
  408: "Request Timeout",
  409: "Conflict",
  410: "Gone",
  415: "Unsupported Media Type",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

export const statusLine = (code: number) => `${code} ${STATUS[code] ?? ""}`.trim();
export const toneOf = (code: number): Tone =>
  code >= 500 ? "danger" : code >= 400 ? "warning" : code >= 300 ? "info" : "success";

export function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
export const span = (ms: number) =>
  ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
export const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;

const BINARY = /^(?:image|audio|video)\/|octet-stream|\/pdf|zip|gzip|protobuf/iu;

/** What a body is, from its content type first and its first characters second. */
export function kindOf(contentType: string, body: string): Kind {
  if (body === "") return "empty";
  if (BINARY.test(contentType) || body.includes("\u0000")) return "binary";
  if (/json/iu.test(contentType)) return "json";
  if (/html/iu.test(contentType)) return "html";
  if (/xml/iu.test(contentType)) return "xml";
  const start = body.trimStart();
  if ((start.startsWith("{") || start.startsWith("[")) && prettyJson(body) !== undefined)
    return "json";
  if (/^<!doctype html|^<html/iu.test(start)) return "html";
  return "text";
}

const pad = (depth: number) => "  ".repeat(depth);

/** JSON re-indented with its numbers and strings exactly as sent; `undefined` when it is not complete JSON. */
export function prettyJson(source: string): string | undefined {
  try {
    JSON.parse(source);
  } catch {
    return undefined;
  }
  let out = "";
  let depth = 0;
  let inString = false;
  for (let at = 0; at < source.length; at++) {
    const char = source[at] as string;
    if (inString) {
      out += char;
      if (char === "\\") out += source[++at] ?? "";
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "{" || char === "[") {
      const close = char === "{" ? "}" : "]";
      let next = at + 1;
      while (/\s/u.test(source[next] ?? "x")) next++;
      if (source[next] === close) {
        out += char + close;
        at = next;
      } else out += `${char}\n${pad(++depth)}`;
    } else if (char === "}" || char === "]") out += `\n${pad(--depth)}${char}`;
    else if (char === ",") out += `,\n${pad(depth)}`;
    else if (char === ":") out += ": ";
    else if (!/\s/u.test(char)) out += char;
  }
  return out;
}

const VOID = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(" "),
);
const RAW = new Set(["script", "style", "pre", "textarea"]);
const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<\/?[A-Za-z][^>]*>|[^<]+|</gu;

interface Piece {
  readonly kind: "open" | "close" | "text" | "flat";
  readonly name: string;
  readonly text: string;
}

/** HTML or XML with one tag per line, indented by depth; script, style and pre contents stay as written. */
export function prettyMarkup(source: string): string {
  const pieces: Piece[] = [];
  for (let match = TOKEN.exec(source); match !== null; match = TOKEN.exec(source)) {
    const token = match[0];
    const name = /^<\/?([A-Za-z][^\s/>]*)/u.exec(token)?.[1]?.toLowerCase() ?? "";
    if (!token.startsWith("<") || token === "<") {
      const text = token.replace(/\s+/gu, " ").trim();
      if (text !== "") pieces.push({ kind: "text", name: "", text });
    } else if (name === "" || token.endsWith("/>") || VOID.has(name))
      pieces.push({ kind: "flat", name: "", text: token });
    else if (token.startsWith("</")) pieces.push({ kind: "close", name, text: token });
    else {
      pieces.push({ kind: "open", name, text: token });
      if (RAW.has(name)) {
        const end = source.toLowerCase().indexOf(`</${name}`, TOKEN.lastIndex);
        if (end > TOKEN.lastIndex) {
          const inner = source.slice(TOKEN.lastIndex, end).trim();
          if (inner !== "") pieces.push({ kind: "flat", name: "", text: inner });
          TOKEN.lastIndex = end;
        }
      }
    }
  }
  const lines: string[] = [];
  let depth = 0;
  for (let at = 0; at < pieces.length; at++) {
    const piece = pieces[at] as Piece;
    const text = pieces[at + 1];
    const close = pieces[at + 2];
    if (
      piece.kind === "open" &&
      text?.kind === "text" &&
      close?.kind === "close" &&
      close.name === piece.name
    ) {
      lines.push(`${"  ".repeat(depth)}${piece.text}${text.text}${close.text}`);
      at += 2;
    } else if (piece.kind === "close")
      lines.push(`${"  ".repeat(Math.max(0, --depth))}${piece.text}`);
    else {
      lines.push(...piece.text.split("\n").map((line) => `${"  ".repeat(depth)}${line}`));
      if (piece.kind === "open") depth++;
    }
  }
  return lines.join("\n");
}

/** The body as it is read: indented JSON or markup when asked and possible, else as received. */
export function pretty(kind: Kind, body: string, enabled: boolean): string {
  if (!enabled) return body;
  if (kind === "json") return prettyJson(body) ?? body;
  if (kind === "html" || kind === "xml") return prettyMarkup(body);
  return body;
}
