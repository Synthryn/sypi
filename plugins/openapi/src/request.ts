import type { Configuration } from "./config.ts";
import { exampleOf, plain } from "./schema.ts";
import type { Content, Operation, Param, Spec } from "./spec.ts";

/** What the person has typed into the try-it form. */
export interface Draft {
  /** Parameter values by `<in>:<name>`. */
  readonly values: Readonly<Record<string, string>>;
  readonly body: string;
  /** The body's media type. */
  readonly type: string;
  readonly server: string;
}
export interface Built {
  readonly method: string;
  readonly url: string;
  /** `Name: value` lines. */
  readonly headers: readonly string[];
  readonly body: string;
  /** Parameters (and the body) still without a value. */
  readonly missing: readonly string[];
}
export interface Field {
  readonly key: string;
  readonly param: Param;
}

const SENDABLE = ["GET", "POST", "PUT", "PATCH", "DELETE"];
/** Headers the HTTP client refuses to take from a request: its destination's credential carries them. */
const CREDENTIAL = /^(authorization|proxy-authorization|cookie|x-api-key|api[-_]?key)$/iu;

/** The parameters the form offers (cookies are not sent by hand). */
export const fieldsOf = (op: Operation, limit: number): Field[] =>
  op.params
    .filter((param) => param.in !== "cookie")
    .slice(0, limit)
    .map((param) => ({ key: `${param.in}:${param.name}`, param }));

/** The server addresses a request can go to, absolute. */
export function serversFor(op: Operation, spec: Spec, config: Configuration): string[] {
  const named = op.servers.length > 0 ? op.servers : spec.servers;
  const base = spec.origin === "" ? config.server : spec.origin;
  const absolute = named.flatMap((url) => {
    try {
      return [new URL(url, base).href.replace(/\/+$/u, "")];
    } catch {
      return [];
    }
  });
  return absolute.length > 0 ? [...new Set(absolute)] : [config.server.replace(/\/+$/u, "")];
}

const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const hasDefault = (schema: unknown) => {
  const found = asObject(schema);
  return (
    Object.hasOwn(found, "default") ||
    Object.hasOwn(found, "example") ||
    Array.isArray(found["enum"])
  );
};

/** What a parameter starts as: its example or default, else a made-up value for the ones that must be given. */
export function initialValue(spec: Spec, param: Param): string {
  if (param.example !== undefined) return plain(param.example);
  return param.required || hasDefault(param.schema)
    ? plain(exampleOf(spec.root, param.schema))
    : "";
}

const isJson = (type: string) => /(^|[/+])json($|[;+])/iu.test(type);

/** The body the spec describes as text: its example for the media type, or one made from its schema. */
export function exampleBody(spec: Spec, content: Content | undefined): string {
  if (content === undefined) return "";
  const value =
    content.example !== undefined ? content.example : exampleOf(spec.root, content.schema);
  if (typeof value === "string" && !isJson(content.type)) return value;
  return value === null && content.schema === undefined ? "" : (JSON.stringify(value) ?? "");
}

/** The media type the form starts with: JSON when the spec offers it. */
export const preferred = (op: Operation): Content | undefined =>
  op.body?.contents.find((content) => isJson(content.type)) ?? op.body?.contents[0];

export function draftFor(op: Operation, spec: Spec, config: Configuration): Draft {
  const content = preferred(op);
  return {
    values: Object.fromEntries(
      fieldsOf(op, config.tryFields).map(({ key, param }) => [key, initialValue(spec, param)]),
    ),
    body: exampleBody(spec, content),
    type: content?.type ?? "",
    server: serversFor(op, spec, config)[0] ?? config.server,
  };
}

const encode = encodeURIComponent;

export function build(op: Operation, draft: Draft): Built {
  const missing: string[] = [];
  const path = op.path.replaceAll(/\{([^}]+)\}/gu, (whole, name: string) => {
    const value = draft.values[`path:${name}`] ?? "";
    if (value === "") {
      missing.push(name);
      return whole;
    }
    return encode(value);
  });
  const query: string[] = [];
  const headers: string[] = [];
  for (const param of op.params) {
    const value = draft.values[`${param.in}:${param.name}`] ?? "";
    if (value === "" && param.required && param.in !== "path" && param.in !== "cookie")
      missing.push(param.name);
    if (value === "") continue;
    if (param.in === "query") query.push(`${encode(param.name)}=${encode(value)}`);
    if (param.in === "header") headers.push(`${param.name}: ${value}`);
  }
  if (draft.body !== "" && draft.type !== "") headers.push(`Content-Type: ${draft.type}`);
  if (op.body?.required === true && draft.body === "") missing.push("body");
  return {
    method: op.method,
    url: `${draft.server.replace(/\/+$/u, "")}${path}${query.length > 0 ? `?${query.join("&")}` : ""}`,
    headers,
    body: draft.body,
    missing,
  };
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** Placeholders for the credentials the operation needs, as curl arguments. */
function credentials(op: Operation, spec: Spec): string[] {
  const out: string[] = [];
  for (const name of op.security) {
    const scheme = spec.schemes[name];
    if (scheme?.kind === "bearer") out.push("-H 'Authorization: Bearer $TOKEN'");
    else if (scheme?.kind === "basic") out.push('-u "$USER:$PASSWORD"');
    else if (scheme?.kind === "header") out.push(`-H '${scheme.name}: $API_KEY'`);
  }
  return [...new Set(out)];
}

/** The curl command for the request; placeholders stand for credentials, never real ones. */
export function curl(built: Built, op: Operation, spec: Spec, config: Configuration): string {
  const parts = [
    `curl -X ${built.method} ${quote(built.url)}`,
    ...built.headers.map((header) => `-H ${quote(header)}`),
    ...(config.curlAuth ? credentials(op, spec) : []),
    ...(built.body === "" ? [] : [`-d ${quote(built.body)}`]),
  ];
  return config.curlMultiline ? parts.join(" \\\n  ") : parts.join(" ");
}

/** The request the HTTP client tool takes, or why it cannot take it. */
export function handoff(built: Built, tool: string): { prompt: string } | { reason: string } {
  if (!SENDABLE.includes(built.method))
    return { reason: `${tool} sends GET, POST, PUT, PATCH and DELETE, not ${built.method}.` };
  const headers = built.headers.filter((line) => !CREDENTIAL.test(line.split(":")[0] ?? ""));
  const type = headers.find((line) => /^content-type:/iu.test(line)) ?? "";
  const asJson = isJson(type.slice(type.indexOf(":") + 1));
  const args = {
    method: built.method,
    url: built.url,
    ...(headers.length > 0 ? { headers } : {}),
    ...(built.body === "" ? {} : asJson ? { json: built.body } : { body: built.body }),
  };
  return {
    prompt: `Call ${tool} with ${JSON.stringify(args)} and show me the response. Do not add credentials: the destination supplies them.`,
  };
}
