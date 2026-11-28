import type { GraphQLNamedType } from "graphql";
import type { Configuration } from "./config.ts";
import {
  describeKind,
  findType,
  kindOf,
  rootKind,
  search,
  similar,
  typeText,
  userTypes,
} from "./explore.ts";
import { Refusal } from "./host.ts";
import { clip, oneLine } from "./nodes.ts";
import type { Outcome, Prepared } from "./run.ts";
import type { Loaded } from "./library.ts";

/** What every tool returns. */
export interface Result {
  readonly type: "graphql-schema" | "graphql-result" | "refused";
  readonly summary: string;
  /** The schema source that was read. */
  readonly source: string;
  readonly status: "ok" | "errors" | "invalid" | "refused";
  readonly columns: string[];
  readonly rows: string[][];
  readonly text: string;
  /** Messages: the server's errors, or what the offline check found. */
  readonly errors: string[];
  readonly truncated: boolean;
  readonly matches: number;
  /** HTTP status of the endpoint's answer; 0 when nothing was sent. */
  readonly httpStatus: number;
  readonly ms: number;
  readonly refused: boolean;
}

export const blank = (over: Partial<Result>): Result => {
  const all: Result = {
    type: "graphql-schema",
    summary: "",
    source: "",
    status: "ok",
    columns: [],
    rows: [],
    text: "",
    errors: [],
    truncated: false,
    matches: 0,
    httpStatus: 0,
    ms: 0,
    refused: false,
    ...over,
  };
  return {
    ...all,
    columns: all.columns.slice(0, 8).map((column) => clip(column, 32)),
    rows: all.rows.slice(0, 64).map((row) => row.slice(0, 8).map((cell) => clip(cell, 200))),
    summary: clip(all.summary, 512),
    source: clip(all.source, 512),
    text: clip(all.text, 65000),
    errors: all.errors.slice(0, 32).map((error) => clip(error, 400)),
  };
};

/** What the model sees when a call is refused: a failed call reads to it as "denied by policy", so the reason travels as a result. */
export const refusal = (reason: string): Result =>
  blank({ type: "refused", status: "refused", summary: reason, text: reason, refused: true });

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export interface SchemaAsk {
  type?: string;
  search?: string;
  source?: string;
  limit?: number;
}

/** Schema overview, one type in full, or a search over names, fields and descriptions. */
export function schemaResult(loaded: Loaded, config: Configuration, ask: SchemaAsk): Result {
  const { schema } = loaded;
  const source = loaded.source.name;
  const limit = ask.limit ?? config.tableRows;
  const row = (type: GraphQLNamedType, via: readonly string[] = []) => [
    type.name,
    kindOf(type),
    describeKind(type),
    oneLine(
      via.length > 0
        ? `${via.slice(0, 4).join(", ")}${type.description ? ` - ${type.description}` : ""}`
        : (type.description ?? ""),
      config.descriptionChars,
    ),
  ];
  const columns = ["Type", "Kind", "Size", "Description"];
  if (ask.type !== undefined) {
    const type = findType(schema, ask.type);
    if (!type) {
      const near = similar(schema, ask.type)
        .slice(0, 8)
        .map((item) => item.name);
      return refusal(
        `No type ${ask.type} in ${source}.${near.length > 0 ? ` Similar: ${near.join(", ")}.` : " Call graphql.schema without type to list them."}`,
      );
    }
    const shown = typeText(schema, type, 200, config.descriptionChars);
    const root = rootKind(schema, type);
    return blank({
      source,
      summary: `${type.name}: ${kindOf(type)}${root ? ` (${root} root)` : ""}, ${describeKind(type)}`,
      text: shown.text,
      truncated: shown.truncated,
      matches: 1,
    });
  }
  if (ask.search !== undefined && ask.search.trim() !== "") {
    const hits = search(schema, ask.search);
    return blank({
      source,
      summary: `${plural(hits.length, "type")} match “${oneLine(ask.search, 80)}” in ${source}`,
      columns,
      rows: hits.slice(0, limit).map((hit) => row(hit.type, hit.via)),
      truncated: hits.length > limit,
      matches: hits.length,
    });
  }
  const types = userTypes(schema);
  const roots = [
    ["query", schema.getQueryType()?.name],
    ["mutation", schema.getMutationType()?.name],
    ["subscription", schema.getSubscriptionType()?.name],
  ].flatMap(([label, name]) => (name ? [`${label} ${name}`] : []));
  return blank({
    source,
    summary:
      `${source}: ${plural(types.length, "type")}; ${roots.join(", ")}. ${loaded.how === "saved" ? "From the saved introspection (it refreshes with the panel's Refresh schema button)." : ""}`.trim(),
    columns,
    rows: types.slice(0, limit).map((type) => row(type)),
    truncated: types.length > limit,
    matches: types.length,
  });
}

/** The result of a query that was checked and, when clean, sent. */
export function queryResult(
  prepared: Prepared,
  outcome: Outcome | undefined,
  source: string,
  note: string,
): Result {
  if (outcome === undefined)
    return blank({
      type: "graphql-result",
      status: "invalid",
      source,
      summary: `Not sent: ${plural(prepared.findings.length, "problem")} found offline${source === "" ? "" : ` against ${source}`}.`,
      errors: [...prepared.findings],
    });
  const table = outcome.table;
  return blank({
    type: "graphql-result",
    status: outcome.errors.length > 0 ? "errors" : "ok",
    source,
    summary: `${prepared.kind ?? "query"}${prepared.name === "" ? "" : ` ${prepared.name}`}: HTTP ${outcome.status} in ${outcome.ms} ms${
      outcome.errors.length > 0 ? `, ${plural(outcome.errors.length, "error")}` : ""
    }${table ? `; list at ${table.path} (${table.total} rows)` : ""}${note === "" ? "" : `. ${note}`}`,
    text: outcome.text,
    errors: [...outcome.errors],
    columns: table ? [...table.columns] : [],
    rows: table ? table.rows.map((rowValues) => [...rowValues]) : [],
    truncated: outcome.cut || (table ? table.total > table.rows.length : false),
    matches: table?.total ?? 0,
    httpStatus: outcome.status,
    ms: outcome.ms,
  });
}

/** Why a query tool call is turned away before anything is checked or sent. */
export function wrongTool(prepared: Prepared, mutate: boolean): Refusal | undefined {
  if (prepared.kind === "subscription")
    return new Refusal("Subscriptions need a websocket; only queries and mutations run over HTTP.");
  if (prepared.kind === "mutation" && !mutate)
    return new Refusal(
      "That is a mutation. graphql.query only runs queries; use graphql.mutate, which asks the person each time.",
    );
  return undefined;
}
