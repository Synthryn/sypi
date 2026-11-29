import { parseLenient } from "./lenient.ts";
import { databaseTitle, day, idOf, list, pageTitle, record, text, type Json } from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST" | "PATCH";
  /** Path and query below the API root, `/v1/...`. */
  readonly path: string;
  /** The JSON body as text; empty for a GET. */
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
export class NotionError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
    /** Notion's error code (`object_not_found`, `validation_error`, ...), when it gave one. */
    readonly code = "",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "Notion refused the token; it is missing, wrong or revoked (store the integration token with the Bearer scheme in the HTTP API connection).",
  403: "The integration may not do this; check its capabilities (read, update, insert content) at notion.so/my-integrations.",
  404: "Not found, or not shared with the integration: open the page in Notion, ••• > Connections, and add the integration.",
  429: "Notion's rate limit was reached; wait a few seconds.",
};

export interface Hit {
  readonly kind: "page" | "database";
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly edited: string;
}
export interface Found<T> {
  readonly items: T[];
  /** Notion says there are more than were fetched. */
  readonly more: boolean;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
/** A block as Notion sends it, with its fetched children. */
export interface Block extends Json {
  children?: Block[];
}
export interface Blocks {
  readonly blocks: Block[];
  /** Blocks beyond the read cap (or below the depth cap, or cut by the host) were not fetched. */
  readonly partial: boolean;
}

/** Blocks whose children are separate pages, not content of this one. */
const SEPARATE = new Set(["child_page", "child_database"]);
const MAX_DEPTH = 3;
const BLOCK_PAGE = 25;

export class Notion {
  constructor(private readonly http: Transport) {}

  /** Runs one request; returns the parsed body and whether the response was cut short. */
  async call(
    method: HttpRequest["method"],
    path: string,
    payload?: unknown,
    mutating = false,
  ): Promise<{ data: Json; truncated: boolean }> {
    const response = await this.http({
      method,
      path,
      body: payload === undefined ? "" : JSON.stringify(payload),
      mutating,
    });
    if (response.withheld && !mutating)
      throw new NotionError(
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
    const body = record(parsed.value);
    if (!ok || body["object"] === "error") {
      const code = text(body["code"]);
      throw new NotionError(
        [`HTTP ${response.status}`, text(body["message"]), STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": "),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
        code,
      );
    }
    // A write the server accepted is done even if its (long) answer was cut.
    if (parsed.value === undefined && !mutating)
      throw new NotionError("The response was empty or not JSON.");
    const cut = response.truncated || !parsed.complete;
    // The last entry of a cut list may be half read: it is dropped, never guessed.
    if (cut && Array.isArray(body["results"])) body["results"] = body["results"].slice(0, -1);
    return { data: body, truncated: cut };
  }

  private hit(raw: unknown): Hit | undefined {
    const item = record(raw);
    const kind = item["object"];
    const id = text(item["id"]);
    if ((kind !== "page" && kind !== "database") || id === "") return undefined;
    return {
      kind,
      id,
      title: kind === "page" ? pageTitle(item) : databaseTitle(item),
      url: text(item["url"]),
      edited: day(item["last_edited_time"]),
    };
  }

  /** Pages and databases the integration can see, newest edit first; an empty query lists the latest. */
  async search(
    query: string,
    kind: "page" | "database" | undefined,
    limit: number,
  ): Promise<Found<Hit>> {
    const { data, truncated } = await this.call("POST", "/v1/search", {
      ...(query === "" ? {} : { query }),
      ...(kind ? { filter: { property: "object", value: kind } } : {}),
      sort: { direction: "descending", timestamp: "last_edited_time" },
      page_size: limit,
    });
    return {
      items: list(data["results"]).flatMap((raw) => this.hit(raw) ?? []),
      more: data["has_more"] === true,
      truncated,
    };
  }

  async page(id: string): Promise<{ page: Json; truncated: boolean }> {
    const { data, truncated } = await this.call("GET", `/v1/pages/${id}`);
    return { page: data, truncated };
  }
  async database(id: string): Promise<{ database: Json; truncated: boolean }> {
    const { data, truncated } = await this.call("GET", `/v1/databases/${id}`);
    return { database: data, truncated };
  }

  /** The content of a page or block: at most `limit` blocks, nested ones (up to three levels) fetched with them. */
  async blocks(id: string, limit: number): Promise<Blocks> {
    let count = 0;
    let partial = false;
    const walk = async (parent: string, level: number): Promise<Block[]> => {
      const out: Block[] = [];
      let cursor: string | undefined;
      while (count < limit) {
        const size = Math.min(BLOCK_PAGE, limit - count);
        const { data, truncated } = await this.call(
          "GET",
          `/v1/blocks/${parent}/children?page_size=${size}${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ""}`,
        );
        for (const raw of list(data["results"])) {
          if (count >= limit) break;
          const block: Block = record(raw);
          count++;
          const type = text(block["type"]);
          if (block["has_children"] === true && !SEPARATE.has(type)) {
            if (level < MAX_DEPTH) block.children = await walk(text(block["id"]), level + 1);
            else partial = true;
          }
          out.push(block);
        }
        const next = data["next_cursor"];
        // A cut response lost its cursor: what follows cannot be asked for.
        if (truncated) partial = true;
        if (truncated || data["has_more"] !== true || typeof next !== "string") return out;
        cursor = next;
      }
      partial = true;
      return out;
    };
    const blocks = await walk(id, 0);
    return { blocks, partial };
  }

  /** Rows of a database, newest edit first, narrowed by a Notion filter object. */
  async query(id: string, filter: Json | undefined, limit: number): Promise<Found<Json>> {
    const { data, truncated } = await this.call("POST", `/v1/databases/${id}/query`, {
      ...(filter ? { filter } : {}),
      sorts: [{ timestamp: "last_edited_time", direction: "descending" }],
      page_size: limit,
    });
    return {
      items: list(data["results"]).map(record),
      more: data["has_more"] === true,
      truncated,
    };
  }

  /** Adds blocks to the end of a page or block. */
  async append(id: string, children: readonly Json[]): Promise<Json> {
    return (await this.call("PATCH", `/v1/blocks/${id}/children`, { children }, true)).data;
  }
  async createPage(
    parent: Json,
    properties: Json,
    children: readonly Json[],
  ): Promise<{ id: string; url: string }> {
    const { data } = await this.call(
      "POST",
      "/v1/pages",
      { parent, properties, ...(children.length > 0 ? { children } : {}) },
      true,
    );
    const id = text(data["id"]);
    return {
      id,
      url: text(data["url"]) || (id ? `https://www.notion.so/${id.replaceAll("-", "")}` : ""),
    };
  }

  /** The page or database an id names: a page first, a database when Notion says it is not a page. */
  async resolve(
    ref: string,
    first: "page" | "database" = "page",
  ): Promise<{ kind: "page" | "database"; id: string; doc: Json; truncated: boolean }> {
    const id = idOf(ref);
    if (!id) throw new NotionError(`“${ref}” is not a Notion page or database link or id.`);
    const fetch = async (kind: "page" | "database") => {
      const got = kind === "page" ? await this.page(id) : await this.database(id);
      return {
        kind,
        id,
        doc: "page" in got ? got.page : got.database,
        truncated: got.truncated,
      };
    };
    try {
      return await fetch(first);
    } catch (error) {
      const wrong =
        error instanceof NotionError &&
        ["object_not_found", "validation_error"].includes(error.code);
      if (!wrong) throw error;
      try {
        return await fetch(first === "page" ? "database" : "page");
      } catch {
        throw error;
      }
    }
  }
}
