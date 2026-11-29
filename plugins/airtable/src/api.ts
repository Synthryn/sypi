import { BASE_ID, OFFSET, RECORD_ID, TABLE_ID } from "./config.ts";
import { parseLenient } from "./lenient.ts";
import {
  airRecord,
  base,
  list,
  record,
  table,
  text,
  type AirRecord,
  type Base,
  type Table,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  /** Path and query below the API root, `/appXXXX/tblXXXX?...`. */
  readonly path: string;
  /** The JSON body as text; empty for a GET or DELETE. */
  readonly body: string;
  /** Whether the request changes something: a failure then leaves the outcome unknown. */
  readonly mutating: boolean;
}
export interface HttpResponse {
  readonly status: number;
  readonly body: string;
  readonly truncated: boolean;
  /** Set when the host withheld the body (credentialed destination, redirect, encoding). */
  readonly withheld?: string;
}
export type Transport = (request: HttpRequest) => Promise<HttpResponse>;

/** `effects` is "none" unless a write may already have been delivered when it failed. */
export class AirtableError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "Airtable refused the token; it is missing, wrong or revoked (store a personal access token with the bearer scheme in the HTTP API connection).",
  403: "The token may not do this: check its scopes (data.records:read, data.records:write, schema.bases:read) and the bases it can reach.",
  404: "Not found, or the token cannot see it.",
  422: "Airtable could not use the request (an unknown field, or a value the field cannot hold).",
  429: "Airtable's rate limit was reached (5 requests a second); wait a moment.",
};

/** One page of a list: Airtable's `offset` is the token that asks for the next one. */
export interface Page<T> {
  readonly items: T[];
  /** The offset token of the next page; "" on the last. */
  readonly next: string;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
export interface Query {
  /** Field names to return (`fields[]`); empty returns every field. */
  readonly fields?: readonly string[];
  readonly formula?: string;
  readonly limit: number;
  readonly offset?: string;
}

export const idOf = (kind: "base" | "table" | "record", value: string): string => {
  const pattern = { base: BASE_ID, table: TABLE_ID, record: RECORD_ID }[kind];
  if (!pattern.test(value))
    throw new AirtableError(
      `“${value}” is not a ${kind} id (${{ base: "app", table: "tbl", record: "rec" }[kind]}… as listed).`,
    );
  return value;
};

export class Airtable {
  constructor(private readonly http: Transport) {}

  /** The answer's JSON and whether the host cut it short. */
  async call(
    method: HttpRequest["method"],
    path: string,
    payload?: unknown,
    mutating = false,
  ): Promise<{ data: Record<string, unknown>; truncated: boolean }> {
    const response = await this.http({
      method,
      path,
      body: payload === undefined ? "" : JSON.stringify(payload),
      mutating,
    });
    if (response.withheld && !mutating)
      throw new AirtableError(
        `The host withheld the response body (${response.withheld}); the destination must allow credentialed response bodies.`,
      );
    const ok = response.status >= 200 && response.status < 300;
    // A destination that withholds credentialed bodies still reports the status of a write.
    if (response.withheld && ok) return { data: {}, truncated: false };
    let parsed: { value: unknown; complete: boolean } = { value: undefined, complete: false };
    try {
      parsed = parseLenient(response.body);
    } catch {
      // handled below
    }
    if (!ok) {
      // `{"error": {"type", "message"}}`, or `{"error": "NOT_FOUND"}`.
      const said = record(parsed.value)["error"];
      const detail =
        typeof said === "string"
          ? said
          : [text(record(said)["type"]), text(record(said)["message"])].filter(Boolean).join(": ");
      throw new AirtableError(
        [`HTTP ${response.status}`, detail, STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": ")
          .slice(0, 600),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
      );
    }
    // A write the server accepted is done even if its answer was cut.
    if (parsed.value === undefined && !mutating)
      throw new AirtableError("The response was empty or not JSON.");
    return { data: record(parsed.value), truncated: response.truncated || !parsed.complete };
  }

  /** A list under `key`; a row the host cut in half is dropped, never guessed. */
  private async rows<T>(
    path: string,
    key: string,
    make: (raw: unknown) => T | undefined,
  ): Promise<Page<T>> {
    const { data, truncated } = await this.call("GET", path);
    const raw = list(data[key]);
    return {
      items: (truncated ? raw.slice(0, -1) : raw).flatMap((one) => make(one) ?? []),
      next: text(data["offset"]),
      truncated,
    };
  }
  private static token(offset: string | undefined): string {
    if (offset === undefined || offset === "") return "";
    if (!OFFSET.test(offset)) throw new AirtableError("offset is not a token Airtable gave.");
    return `offset=${encodeURIComponent(offset)}`;
  }

  /** The bases the token can reach. */
  bases(offset = ""): Promise<Page<Base>> {
    const paging = Airtable.token(offset);
    return this.rows(`/meta/bases${paging && `?${paging}`}`, "bases", base);
  }
  /** A base's tables with their fields (the schema). */
  tables(baseId: string): Promise<Page<Table>> {
    return this.rows(`/meta/bases/${idOf("base", baseId)}/tables`, "tables", table);
  }
  /** One table by id; its fields are what the records table and the write parser need. */
  async table(
    baseId: string,
    tableId: string,
  ): Promise<{ found: Table | undefined; cut: boolean }> {
    idOf("table", tableId);
    const all = await this.tables(baseId);
    return { found: all.items.find((one) => one.id === tableId), cut: all.truncated };
  }

  /** A page of records. `fields[]` keeps the answer small: Airtable returns every field otherwise. */
  records(baseId: string, tableId: string, query: Query): Promise<Page<AirRecord>> {
    const parts = [
      `pageSize=${query.limit}`,
      ...(query.fields ?? []).map((name) => `fields%5B%5D=${encodeURIComponent(name)}`),
      ...(query.formula ? [`filterByFormula=${encodeURIComponent(query.formula)}`] : []),
      Airtable.token(query.offset),
    ].filter(Boolean);
    return this.rows(
      `/${idOf("base", baseId)}/${idOf("table", tableId)}?${parts.join("&")}`,
      "records",
      airRecord,
    );
  }
  async record(
    baseId: string,
    tableId: string,
    id: string,
  ): Promise<{ found: AirRecord; truncated: boolean }> {
    const { data, truncated } = await this.call(
      "GET",
      `/${idOf("base", baseId)}/${idOf("table", tableId)}/${idOf("record", id)}`,
    );
    const found = airRecord(data);
    if (!found) throw new AirtableError(`No record ${id}.`);
    return { found, truncated };
  }

  /** Writes: `body` is exactly what the approval card showed. */
  async create(baseId: string, tableId: string, body: unknown): Promise<AirRecord | undefined> {
    const made = await this.call(
      "POST",
      `/${idOf("base", baseId)}/${idOf("table", tableId)}`,
      body,
      true,
    );
    return airRecord(made.data);
  }
  async update(
    baseId: string,
    tableId: string,
    id: string,
    body: unknown,
  ): Promise<AirRecord | undefined> {
    const made = await this.call(
      "PATCH",
      `/${idOf("base", baseId)}/${idOf("table", tableId)}/${idOf("record", id)}`,
      body,
      true,
    );
    return airRecord(made.data);
  }
  /** Deletes one record; true when Airtable says it is gone. */
  async remove(baseId: string, tableId: string, id: string): Promise<boolean> {
    const { data } = await this.call(
      "DELETE",
      `/${idOf("base", baseId)}/${idOf("table", tableId)}/${idOf("record", id)}`,
      undefined,
      true,
    );
    // A destination that withholds credentialed bodies reports only the status: that is success.
    return data["deleted"] !== false;
  }
}
