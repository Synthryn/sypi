import {
  getVariableValues,
  GraphQLError,
  Kind,
  parse,
  validate,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from "graphql";
import type { Configuration } from "./config.ts";
import { isRecord } from "./guards.ts";
import { Refusal, type Host } from "./host.ts";
import { clip, oneLine } from "./nodes.ts";

export type OperationKind = "query" | "mutation" | "subscription";

/** A request checked offline: what it asks to run and what, if anything, is wrong with it. */
export interface Prepared {
  readonly query: string;
  /** Variables as the JSON text the person wrote (empty for none). */
  readonly variables: string;
  /** Absent when the text does not parse or names no operation. */
  readonly kind: OperationKind | undefined;
  readonly name: string;
  /** Names of the document's operations. */
  readonly operations: readonly string[];
  readonly findings: readonly string[];
  /** Whether a schema was there to check against. */
  readonly validated: boolean;
  readonly body: string;
}

const where = (error: GraphQLError) => {
  const at = error.locations?.[0];
  return `${at ? `${at.line}:${at.column} ` : ""}${oneLine(error.message, 240)}`;
};

/** Parses and, with a schema, validates the query and coerces the variables; nothing is sent. */
export function prepare(
  schema: GraphQLSchema | undefined,
  query: string,
  variablesText: string,
  operationName: string,
): Prepared {
  const findings: string[] = [];
  let variables: Record<string, unknown> = {};
  if (variablesText.trim() !== "")
    try {
      const parsed: unknown = JSON.parse(variablesText);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        findings.push("variables: must be a JSON object");
      else variables = parsed as Record<string, unknown>;
    } catch {
      findings.push("variables: not valid JSON");
    }
  const base = {
    query,
    variables: variablesText.trim(),
    name: operationName,
    operations: [] as string[],
    validated: false,
  };
  let document;
  try {
    document = parse(query);
  } catch (error) {
    return {
      ...base,
      kind: undefined,
      findings: [
        error instanceof GraphQLError ? `syntax ${where(error)}` : "syntax: not a query",
        ...findings,
      ],
      body: "",
    };
  }
  const defined = document.definitions.filter(
    (item): item is OperationDefinitionNode => item.kind === Kind.OPERATION_DEFINITION,
  );
  const names = defined.map((item) => item.name?.value ?? "");
  let operation: OperationDefinitionNode | undefined;
  if (defined.length === 0) findings.push("the document defines no operation");
  else if (operationName !== "") {
    operation = defined.find((item) => item.name?.value === operationName);
    if (!operation)
      findings.push(
        `no operation named ${operationName}; the document has ${names.map((name) => name || "(anonymous)").join(", ")}`,
      );
  } else if (defined.length === 1) operation = defined[0];
  else
    findings.push(
      `the document has several operations (${names.map((name) => name || "(anonymous)").join(", ")}); name the one to run`,
    );
  if (schema) {
    findings.push(...validate(schema, document).map(where));
    if (operation && findings.length === 0) {
      const coerced = getVariableValues(schema, operation.variableDefinitions ?? [], variables);
      if (coerced.errors)
        findings.push(
          ...coerced.errors.map((error) => `variables: ${oneLine(error.message, 240)}`),
        );
    }
  }
  const sent = operationName === "" && names.length === 1 ? (names[0] ?? "") : operationName;
  return {
    ...base,
    kind: operation?.operation,
    name: operation?.name?.value ?? sent,
    operations: names,
    findings,
    validated: schema !== undefined,
    body: JSON.stringify({
      query,
      ...(operation?.name ? { operationName: operation.name.value } : {}),
      ...(Object.keys(variables).length > 0 ? { variables } : {}),
    }),
  };
}

/** What the endpoint answered, ready to show. */
export interface Outcome {
  readonly status: number;
  readonly ms: number;
  readonly size: number;
  readonly data: unknown;
  /** The server's errors, one line each (with the path they concern). */
  readonly errors: readonly string[];
  /** The result as indented JSON, cut to the configured length. */
  readonly text: string;
  readonly cut: boolean;
  readonly table: Table | undefined;
}
export interface Table {
  /** Where in the data the list was found, such as `users` or `repository.issues`. */
  readonly path: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly total: number;
}

const cellOf = (value: unknown): string =>
  value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);

/** The first list of objects in the data (relay `edges` are unwrapped to their nodes), as a table. */
export function tableOf(data: unknown, config: Configuration): Table | undefined {
  const find = (value: unknown, path: string, depth: number): Table | undefined => {
    if (Array.isArray(value) && value.length > 0 && value.every(isRecord)) {
      const items = value as Record<string, unknown>[];
      const nodes = items.every((item) => isRecord(item["node"]))
        ? items.map((item) => item["node"] as Record<string, unknown>)
        : items;
      const keys = [...new Set(nodes.slice(0, 20).flatMap((node) => Object.keys(node)))];
      const flat = (key: string) =>
        nodes.every((node) => !isRecord(node[key]) && !Array.isArray(node[key]));
      const columns = [...keys.filter(flat), ...keys.filter((key) => !flat(key))].slice(
        0,
        config.tableColumns,
      );
      return {
        path,
        columns,
        rows: nodes
          .slice(0, config.tableRows)
          .map((node) => columns.map((key) => cellOf(node[key]))),
        total: nodes.length,
      };
    }
    if (!isRecord(value) || depth >= 5) return undefined;
    for (const [key, inner] of Object.entries(value)) {
      const found = find(inner, path === "" ? key : `${path}.${key}`, depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  return find(data, "", 0);
}

/** Sends a prepared request and reads the answer. */
export async function execute(
  host: Host,
  occurrenceId: string,
  config: Configuration,
  prepared: Prepared,
): Promise<Outcome> {
  const reply = await host.post(occurrenceId, config, prepared.body);
  if (reply.withheld !== "") throw new Refusal(`The answer was withheld: ${reply.withheld}.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.body);
  } catch {
    throw new Refusal(
      reply.truncated
        ? `The answer is larger than the 16 KB the host hands back (HTTP ${reply.status}). Ask for fewer fields or a smaller page (first: 5), then run it again.`
        : `The endpoint answered HTTP ${reply.status} without JSON: ${oneLine(reply.body, 200)}.`,
    );
  }
  const envelope = isRecord(parsed) ? parsed : {};
  const errors = (Array.isArray(envelope["errors"]) ? (envelope["errors"] as unknown[]) : []).map(
    (error) => {
      const item = isRecord(error) ? error : {};
      const path = Array.isArray(item["path"]) ? ` (at ${item["path"].join(".")})` : "";
      return clip(
        `${oneLine(typeof item["message"] === "string" ? item["message"] : cellOf(error), 300)}${path}`,
        340,
      );
    },
  );
  const pretty = JSON.stringify(
    isRecord(parsed) && "data" in envelope ? { data: envelope["data"] } : parsed,
    null,
    2,
  );
  return {
    status: reply.status,
    ms: reply.ms,
    size: Buffer.byteLength(reply.body),
    data: envelope["data"],
    errors,
    text: clip(pretty, config.resultChars),
    cut: pretty.length > config.resultChars || reply.truncated,
    table: tableOf(envelope["data"], config),
  };
}

/** The operation names of a document, empty strings for anonymous ones; none when it does not parse. */
export function operationNames(query: string): string[] {
  try {
    return parse(query)
      .definitions.filter(
        (item): item is OperationDefinitionNode => item.kind === Kind.OPERATION_DEFINITION,
      )
      .map((item) => item.name?.value ?? "");
  } catch {
    return [];
  }
}
