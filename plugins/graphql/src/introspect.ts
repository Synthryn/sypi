import {
  buildClientSchema,
  getIntrospectionQuery,
  type GraphQLSchema,
  type IntrospectionQuery,
} from "graphql";
import { Refusal, type Reply } from "./host.ts";
import { oneLine } from "./nodes.ts";

/** Sends a GraphQL request body and returns what came back. */
export type Post = (body: string) => Promise<Reply>;

const compact = (query: string) => query.replaceAll(/\s+/gu, " ").trim();
const FULL = (descriptions: boolean) => getIntrospectionQuery({ descriptions });
/** The type fragments of the standard introspection query, reused for the one-type queries. */
const fragments = (descriptions: boolean, from = "FullType") => {
  const full = FULL(descriptions);
  return compact(full.slice(full.indexOf(`fragment ${from}`)));
};
const headQuery = (descriptions: boolean) =>
  "query SchemaHead { __schema { queryType { name } mutationType { name } subscriptionType { name } " +
  `types { name } directives { name ${descriptions ? "description " : ""}locations args { ...InputValue } } } }`;

interface Envelope {
  data?: unknown;
  errors?: { message?: unknown }[];
}

function unwrap(reply: Reply, what: string): Record<string, unknown> {
  if (reply.withheld !== "")
    throw new Refusal(`The server's answer was withheld: ${reply.withheld}.`);
  let parsed: Envelope;
  try {
    parsed = JSON.parse(reply.body) as Envelope;
  } catch {
    throw new Refusal(
      `The endpoint answered ${what} with HTTP ${reply.status} and no JSON${
        reply.truncated ? " (cut at the host's 16 KB limit)" : `: ${oneLine(reply.body, 160)}`
      }.`,
    );
  }
  const errors = (parsed.errors ?? [])
    .map((error) => (typeof error.message === "string" ? error.message : ""))
    .filter(Boolean);
  if (
    typeof parsed.data !== "object" ||
    parsed.data === null ||
    (reply.status >= 400 && errors.length > 0)
  )
    throw new Refusal(
      `The endpoint refused ${what}: HTTP ${reply.status}${errors.length > 0 ? `, ${oneLine(errors.join("; "), 300).replace(/\.$/u, "")}` : ""}. ${
        reply.status === 401 || reply.status === 403
          ? "Check the token (Connect an HTTP API). "
          : "Many servers switch introspection off; point schemaFile at an SDL or introspection JSON file instead. "
      }`.trim(),
    );
  return parsed.data as Record<string, unknown>;
}

const body = (query: string) => JSON.stringify({ query: compact(query) });

/**
 * The schema of an endpoint. One query asks for everything; when the host cuts the answer at the
 * destination's size cap, the type names come first and the types follow in batches that shrink until they fit.
 */
export async function introspect(post: Post, descriptions: boolean): Promise<IntrospectionQuery> {
  const first = await post(body(FULL(descriptions)));
  if (!first.truncated) return unwrap(first, "introspection") as unknown as IntrospectionQuery;
  const head = unwrap(
    await post(body(`${headQuery(descriptions)} ${fragments(descriptions, "InputValue")}`)),
    "introspection",
  )["__schema"] as { types: { name: string }[] } & Record<string, unknown>;
  const names = head.types.map((type) => type.name).filter((name) => !name.startsWith("__"));
  const types: unknown[] = [];
  let size = 8;
  for (let at = 0; at < names.length;) {
    const batch = names.slice(at, at + size);
    const query = `query Types { ${batch
      .map((name, n) => `t${n}: __type(name: ${JSON.stringify(name)}) { ...FullType }`)
      .join(" ")} } ${fragments(descriptions)}`;
    const reply = await post(body(query));
    if (reply.truncated) {
      if (size === 1)
        throw new Refusal(
          `The type ${batch[0] ?? ""} alone is larger than the 16 KB the host hands back; point schemaFile at a schema or introspection file instead.`,
        );
      size = Math.max(1, Math.floor(size / 2));
      continue;
    }
    const data = unwrap(reply, "introspection");
    batch.forEach((_, n) => types.push(data[`t${n}`]));
    at += batch.length;
  }
  return { __schema: { ...head, types } } as unknown as IntrospectionQuery;
}

export const schemaOf = (result: IntrospectionQuery): GraphQLSchema => buildClientSchema(result);
