import { parseLenient } from "./lenient.ts";
import { day, list, record, text, type Json } from "./models.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

export interface HttpRequest {
  readonly method: "GET" | "POST" | "PUT";
  /** Path and query below the site root, `/wiki/api/v2/...`. */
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
export class ConfluenceError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "Confluence refused the request as unauthenticated; the token is missing, wrong or revoked (scheme `basic` with your Atlassian email and an API token).",
  403: "Confluence denied access; the account may not view or edit this (needs the space permission).",
  404: "Not found: the page or space does not exist or is not visible to this account.",
  409: "The page changed meanwhile (version conflict); read it again and retry.",
  429: "Confluence's rate limit was reached; wait a minute.",
};

export interface Hit {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly space: string;
  readonly url: string;
  readonly edited: string;
}
export interface Space {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly type: string;
}
export interface Found<T> {
  readonly items: T[];
  /** Confluence says there are more than were fetched. */
  readonly more: boolean;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
/** A page as Confluence sends it: the body in one representation. */
export interface RawPage {
  readonly id: string;
  readonly title: string;
  readonly spaceId: string;
  readonly parentId: string;
  readonly version: number;
  readonly edited: string;
  readonly url: string;
  readonly representation: "storage" | "atlas_doc_format";
  readonly body: string;
  /** The host cut the response: the body (and anything after it) may be missing its end. */
  readonly truncated: boolean;
}

const q = encodeURIComponent;

/** The `value` of a cut-off body: the text that was read, up to where the host stopped. */
function cutValue(raw: string): string {
  const start = raw.search(/"storage"\s*:\s*\{/u);
  const head = /"value"\s*:\s*"/u.exec(raw.slice(Math.max(0, start)));
  if (start < 0 || !head) return "";
  let piece = raw.slice(start + head.index + head[0].length);
  const end = /(?<!\\)(?:\\\\)*"/u.exec(piece);
  if (end) piece = piece.slice(0, end.index + end[0].length - 1);
  // A cut may leave half an escape at the end.
  piece = piece.replace(/\\(?:u[0-9a-fA-F]{0,3})?$/u, "");
  try {
    return String(JSON.parse(`"${piece}"`));
  } catch {
    return "";
  }
}

export class Confluence {
  private readonly spaces = new Map<string, Promise<Space | undefined>>();
  constructor(
    readonly site: string,
    private readonly http: Transport,
  ) {}

  /** Runs one request; returns the parsed body, the raw text and whether the response was cut short. */
  async call(
    method: HttpRequest["method"],
    path: string,
    payload?: unknown,
    mutating = false,
  ): Promise<{ data: Json; raw: string; truncated: boolean }> {
    const response = await this.http({
      method,
      path,
      body: payload === undefined ? "" : JSON.stringify(payload),
      mutating,
    });
    if (response.withheld && !mutating)
      throw new ConfluenceError(
        `The host withheld the response body (${response.withheld}); the destination must allow credentialed response bodies.`,
      );
    const ok = response.status >= 200 && response.status < 300;
    // A destination that withholds credentialed bodies still reports the status of a write.
    if (response.withheld && ok) return { data: {}, raw: "", truncated: false };
    let parsed: { value: unknown; complete: boolean } = { value: undefined, complete: false };
    try {
      parsed = parseLenient(response.body);
    } catch {
      // handled below
    }
    const body = record(parsed.value);
    if (!ok) {
      // v2 answers {errors:[{title,detail}]}, v1 {message}.
      const reason = [
        ...list(body["errors"]).map((entry) =>
          [text(record(entry)["title"]), text(record(entry)["detail"])].filter(Boolean).join(": "),
        ),
        text(body["message"]),
      ]
        .filter((part) => part)
        .join("; ");
      throw new ConfluenceError(
        [`HTTP ${response.status}`, clipLine(reason, 300), STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": "),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
      );
    }
    // A write the server accepted is done even if its (long) answer was cut.
    if (parsed.value === undefined && !mutating)
      throw new ConfluenceError("The response was empty or not JSON.");
    const cut = response.truncated || !parsed.complete;
    // The last entry of a cut list may be half read: it is dropped, never guessed.
    if (cut && Array.isArray(body["results"])) body["results"] = body["results"].slice(0, -1);
    return { data: body, raw: response.body, truncated: cut };
  }

  private link(webui: string, id: string): string {
    return `${this.site}/wiki${webui || `/pages/viewpage.action?pageId=${id}`}`;
  }

  /** Content matching a CQL query, newest first unless the query orders it. */
  async search(cql: string, limit: number): Promise<Found<Hit>> {
    const { data, truncated } = await this.call(
      "GET",
      `/wiki/rest/api/search?cql=${q(cql)}&limit=${limit}`,
    );
    const items = list(data["results"]).flatMap((raw): Hit[] => {
      const item = record(raw);
      const content = record(item["content"]);
      const id = text(content["id"]);
      if (id === "") return [];
      const space = /^\/spaces\/([^/]+)/u.exec(
        text(record(item["resultGlobalContainer"])["displayUrl"]),
      );
      return [
        {
          id,
          type: text(content["type"]) || "page",
          title: text(content["title"]) || text(item["title"]) || "Untitled",
          space: space?.[1] ?? text(record(content["space"])["key"]),
          url: this.link(text(record(content["_links"])["webui"]) || text(item["url"]), id),
          edited: day(item["lastModified"]),
        },
      ];
    });
    return { items, more: record(data["_links"])["next"] !== undefined, truncated };
  }

  private space(raw: unknown): Space {
    const item = record(raw);
    return {
      id: text(item["id"]),
      key: text(item["key"]),
      name: text(item["name"]) || text(item["key"]),
      type: text(item["type"]),
    };
  }

  /** The spaces the account can see, by name. */
  async listSpaces(limit: number): Promise<Found<Space>> {
    const { data, truncated } = await this.call(
      "GET",
      `/wiki/api/v2/spaces?limit=${limit}&sort=name`,
    );
    return {
      items: list(data["results"])
        .map((raw) => this.space(raw))
        .filter((space) => space.id !== ""),
      more: record(data["_links"])["next"] !== undefined,
      truncated,
    };
  }

  /** A space by key; undefined when there is none the account can see. */
  byKey(key: string): Promise<Space | undefined> {
    let found = this.spaces.get(key);
    if (!found) {
      found = this.call("GET", `/wiki/api/v2/spaces?keys=${q(key)}&limit=1`).then(({ data }) => {
        const first = this.space(list(data["results"])[0]);
        return first.id === "" ? undefined : first;
      });
      this.spaces.set(key, found);
      found.catch(() => this.spaces.delete(key));
    }
    return found;
  }
  /** A space by id; undefined when it cannot be read (the page is then shown without it). */
  byId(id: string): Promise<Space | undefined> {
    let found = this.spaces.get(`#${id}`);
    if (!found) {
      found = this.call("GET", `/wiki/api/v2/spaces/${q(id)}`).then(({ data }) => {
        const space = this.space(data);
        return space.id === "" ? undefined : space;
      });
      this.spaces.set(`#${id}`, found);
    }
    return found.catch(() => undefined);
  }

  /** A page with its body as storage format, or as Atlassian document format when only that came. */
  async page(id: string): Promise<RawPage> {
    const { data, raw, truncated } = await this.call(
      "GET",
      `/wiki/api/v2/pages/${q(id)}?body-format=storage`,
    );
    if (text(data["id"]) === "" && !truncated)
      throw new ConfluenceError(`Page ${id} was not found.`);
    const body = record(data["body"]);
    const storage = text(record(body["storage"])["value"]);
    const adf = text(record(body["atlas_doc_format"])["value"]);
    const links = record(data["_links"]);
    return {
      id: text(data["id"]) || id,
      title: text(data["title"]) || "Untitled",
      spaceId: text(data["spaceId"]),
      parentId: text(data["parentId"]),
      version: Number(record(data["version"])["number"]) || 0,
      edited: day(record(data["version"])["createdAt"]),
      url: text(links["base"])
        ? `${text(links["base"])}${text(links["webui"])}`
        : this.link(text(links["webui"]), id),
      ...(storage === "" && adf !== ""
        ? { representation: "atlas_doc_format" as const, body: adf }
        : {
            representation: "storage" as const,
            body: storage || (truncated ? cutValue(raw) : ""),
          }),
      truncated,
    };
  }

  async createPage(
    spaceId: string,
    parentId: string | undefined,
    title: string,
    storage: string,
  ): Promise<{ id: string; url: string }> {
    const { data } = await this.call(
      "POST",
      "/wiki/api/v2/pages",
      {
        spaceId,
        status: "current",
        title,
        ...(parentId ? { parentId } : {}),
        body: { representation: "storage", value: storage },
      },
      true,
    );
    const id = text(data["id"]);
    const links = record(data["_links"]);
    return {
      id,
      url: text(links["webui"])
        ? `${text(links["base"]) || `${this.site}/wiki`}${text(links["webui"])}`
        : id
          ? this.link("", id)
          : "",
    };
  }

  /** Replaces a page's body; Confluence needs the next version number and refuses a stale one. */
  async updatePage(page: RawPage, storage: string, message: string): Promise<void> {
    await this.call(
      "PUT",
      `/wiki/api/v2/pages/${q(page.id)}`,
      {
        id: page.id,
        status: "current",
        title: page.title,
        body: { representation: "storage", value: storage },
        version: { number: page.version + 1, message },
      },
      true,
    );
  }
}
