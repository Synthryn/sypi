import { METHODS, type Configuration, type Method } from "./config.ts";
import { HttpError, type Sent } from "./host.ts";
import { CREDENTIAL_HEADER } from "./imports.ts";
import { expand } from "./vars.ts";

/** What a call or a saved request says before variables are filled in. */
export interface Draft {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** Body as JSON text: checked, and sent as application/json. */
  readonly json?: string;
}

const REFUSED_HEADER =
  /^(?:accept-encoding|host|authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|forwarded|x-forwarded-.*|proxy-.*|connection|content-length|transfer-encoding|upgrade|trailer|te|expect)$/iu;
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u;
/** The host's request cap covers body and headers together. */
const REQUEST_BYTES = 16 * 1024;

/** `Name: value` lines as headers; a later line replaces an earlier one of the same name. */
export function headerList(lines: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon < 1)
      throw new HttpError(`A header is written “Name: value”, not “${line.slice(0, 60)}”.`);
    out[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return out;
}
export const headerLines = (headers: Readonly<Record<string, string>>) =>
  Object.entries(headers).map(([name, value]) => `${name}: ${value}`);

/** `name=value` lines as variables. */
export function variableList(lines: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of lines) {
    const at = line.indexOf("=");
    if (at < 1)
      throw new HttpError(`A variable is written “name=value”, not “${line.slice(0, 60)}”.`);
    out[line.slice(0, at).trim()] = line.slice(at + 1);
  }
  return out;
}

/** A request ready for the host: variables filled in, every limit the host enforces checked up front with a reason. */
export function prepare(
  draft: Draft,
  scope: Readonly<Record<string, string>>,
  where: string,
  config: Configuration,
): Sent {
  const missing = new Set<string>();
  const fill = (text: string) => expand(text, scope, missing);
  const method = draft.method.toUpperCase();
  const url = fill(draft.url.trim());
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(draft.headers)) headers[name] = fill(value);
  const body = fill(draft.json ?? draft.body);
  if (missing.size > 0)
    throw new HttpError(
      `No value for ${[...missing].map((name) => `{{${name}}}`).join(", ")} in ${where}. Define it with http.env.set (or pass it in vars).`,
    );
  if (!METHODS.some((known) => known === method))
    throw new HttpError(
      `${method} is not available: the network layer sends ${METHODS.join(", ")}.`,
    );
  if (!URL.canParse(url) || !/^https?:\/\//iu.test(url))
    throw new HttpError(`“${url.slice(0, 120)}” is not an absolute http(s) URL.`);
  const parsed = new URL(url);
  if (parsed.username || parsed.password)
    throw new HttpError(
      "Credentials in the URL are refused: store them on the destination's credential instead.",
    );
  parsed.hash = "";
  if (draft.json !== undefined)
    try {
      JSON.parse(body);
    } catch {
      throw new HttpError("json is not valid JSON text.");
    }
  if (draft.json !== undefined && draft.body !== "")
    throw new HttpError("Give body or json, not both.");
  if (method === "GET" && body !== "") throw new HttpError("A GET request carries no body.");
  for (const [name, value] of Object.entries(headers)) {
    if (CREDENTIAL_HEADER.test(name))
      throw new HttpError(
        `The ${name} header cannot be set here: the destination's stored credential supplies it.`,
      );
    if (REFUSED_HEADER.test(name))
      throw new HttpError(`The ${name} header is set by the host and cannot be given.`);
    if (!TOKEN.test(name) || /[\r\n]/u.test(value))
      throw new HttpError(`The header “${name.slice(0, 40)}” is not valid.`);
  }
  const has = (wanted: string) =>
    Object.keys(headers).some((name) => name.toLowerCase() === wanted);
  if (draft.json !== undefined && !has("content-type"))
    headers["Content-Type"] = "application/json";
  if (!has("accept")) headers["Accept"] = "application/json, text/plain;q=0.9, */*;q=0.5";
  if (config.userAgent !== "" && !has("user-agent")) headers["User-Agent"] = config.userAgent;
  if (Buffer.byteLength(body) + Buffer.byteLength(JSON.stringify(headers)) > REQUEST_BYTES)
    throw new HttpError(
      `The request is larger than the host's ${REQUEST_BYTES / 1024} KB limit for body and headers.`,
    );
  return { method: method as Method, url: parsed.href, headers, body };
}
