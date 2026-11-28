import type { Content, Reply, Spec } from "../../openapi/src/spec.ts";
import type { Configuration } from "./config.ts";
import { generate, hash, random } from "./generate.ts";
import type { Override } from "./overrides.ts";
import type { Route } from "./routes.ts";

export interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface Ask {
  readonly route: Route;
  readonly spec: Spec;
  readonly config: Configuration;
  readonly override: Override | undefined;
  readonly accept: string;
  /** A status the caller asked for (the `x-mock-status` header). */
  readonly wanted: number | undefined;
}

const JSON_TYPE = /json/iu;

/** The reply a status names: the exact code, a range (`2XX`), else `default` for an error. */
function replyFor(replies: readonly Reply[], status: number): Reply | undefined {
  return (
    replies.find((item) => item.status === String(status)) ??
    replies.find((item) => item.status.toUpperCase() === `${Math.floor(status / 100)}XX`) ??
    (status >= 400 ? replies.find((item) => item.status === "default") : undefined)
  );
}

/** Without a request for a status: the lowest 2xx the spec lists, else `default` as 200, else the first listed. */
function firstReply(replies: readonly Reply[]): { reply: Reply | undefined; status: number } {
  const success = replies
    .filter((item) => /^2\d\d$/u.test(item.status))
    .toSorted((a, b) => Number(a.status) - Number(b.status))[0];
  if (success) return { reply: success, status: Number(success.status) };
  const fallback = replies.find((item) => item.status === "default") ?? replies[0];
  const code = Number(fallback?.status);
  return { reply: fallback, status: Number.isInteger(code) ? code : 200 };
}

/** The content type the client accepts, else JSON, else the first one. */
function contentFor(contents: readonly Content[], accept: string): Content | undefined {
  for (const token of accept.split(",")) {
    const wanted = (token.split(";")[0] ?? "").trim().toLowerCase();
    const found = contents.find(
      (item) =>
        item.type.toLowerCase() === wanted ||
        wanted === "*/*" ||
        (wanted.endsWith("/*") && item.type.toLowerCase().startsWith(wanted.slice(0, -1))),
    );
    if (found) return found;
  }
  return contents.find((item) => JSON_TYPE.test(item.type)) ?? contents[0];
}

const text = (value: unknown, json: boolean): string =>
  typeof value === "string" && !json ? value : (JSON.stringify(value) ?? "null");

/** The response to a request: the override's, else the spec's example, else a value made from the schema. */
export function answer(ask: Ask): Answer {
  const { route, spec, config, override } = ask;
  const replies = route.op?.replies ?? [];
  const wanted = ask.wanted ?? override?.status;
  const picked =
    wanted === undefined
      ? firstReply(replies)
      : { reply: replyFor(replies, wanted), status: wanted };
  const { reply, status } = picked;
  const headers: Record<string, string> = { "x-mock-route": route.key };
  let type = "";
  let body = "";
  if (override?.body !== undefined) {
    type = typeof override.body === "string" ? "text/plain" : "application/json";
    body = text(override.body, type === "application/json");
  } else if (reply) {
    const content = contentFor(reply.contents, ask.accept);
    if (content && (content.example !== undefined || content.schema !== undefined)) {
      type = content.type;
      const json = JSON_TYPE.test(type);
      const value =
        config.examples === "spec" && content.example !== undefined
          ? content.example
          : generate(
              {
                root: spec.root,
                rand: random(hash(`${config.seed}:${route.key}:${status}`)),
                given: config.examples === "spec",
                arrayItems: config.arrayItems,
              },
              content.schema,
            );
      body = text(value, json);
    }
  }
  for (const [name, value] of Object.entries(override?.headers ?? {}))
    headers[name.toLowerCase()] = value;
  if (status < 200 || status === 204 || status === 205 || status === 304) body = "";
  else if (body !== "" && headers["content-type"] === undefined)
    headers["content-type"] = `${type || "application/json"}; charset=utf-8`;
  return { status, headers, body };
}
