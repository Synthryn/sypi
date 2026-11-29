import { parseLenient } from "./lenient.ts";
import {
  entry,
  incident,
  list,
  note,
  onCall,
  record,
  text,
  type Entry,
  type Incident,
  type Note,
  type OnCall,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST" | "PUT";
  /** Path and query below the API root, `/incidents?...`. */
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
export class IncidentsError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  400: "A change may need the From header: set `from` in the package settings to the email of a PagerDuty user (required with an account-level API key).",
  401: "PagerDuty refused the key; it is missing, wrong or revoked (store it with the `Token token=` scheme in the HTTP API connection).",
  403: "The key may not do this (a read-only key cannot acknowledge, resolve or add notes).",
  404: "Not found, or the key cannot see it.",
  429: "PagerDuty's rate limit was reached; wait a minute.",
};

export interface Found<T> {
  readonly items: T[];
  /** More rows exist than were returned. */
  readonly more: boolean;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
/** An incident id: PagerDuty's short upper-case alphanumeric ids (`Q2K8F1AB3C4D5`). */
export const ID = /^[A-Z0-9]{3,32}$/u;
export const OPEN = ["triggered", "acknowledged"] as const;
export const STATUSES = ["open", "triggered", "acknowledged", "resolved"] as const;
/** The `[]` of PagerDuty's array parameters, percent-encoded so the URL parses everywhere. */
const ARR = "%5B%5D";

export class Incidents {
  constructor(private readonly http: Transport) {}

  /** The answer's JSON and whether the host cut it short. */
  async call(
    method: HttpRequest["method"],
    path: string,
    payload?: unknown,
    mutating = false,
  ): Promise<{ data: unknown; truncated: boolean }> {
    const response = await this.http({
      method,
      path,
      body: payload === undefined ? "" : JSON.stringify(payload),
      mutating,
    });
    if (response.withheld && !mutating)
      throw new IncidentsError(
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
      const error = record(record(parsed.value)["error"]);
      const said = [text(error["message"]), ...list(error["errors"]).map(text)].filter(Boolean);
      throw new IncidentsError(
        [`HTTP ${response.status}`, said.join("; "), STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": ")
          .slice(0, 600),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
      );
    }
    // A write the server accepted is done even if its answer was cut.
    if (parsed.value === undefined && !mutating)
      throw new IncidentsError("The response was empty or not JSON.");
    return { data: parsed.value, truncated: response.truncated || !parsed.complete };
  }

  /** A list under `key`; PagerDuty says `more`. A row the host cut in half is dropped, never guessed. */
  private async rows<T>(
    path: string,
    key: string,
    make: (raw: unknown) => T | undefined,
  ): Promise<Found<T>> {
    const { data, truncated } = await this.call("GET", path);
    const raw = list(record(data)[key]);
    const all = (truncated ? raw.slice(0, -1) : raw).flatMap((one) => make(one) ?? []);
    return { items: all, more: record(data)["more"] === true, truncated };
  }

  /** Incidents by status, highest urgency then newest first. */
  incidents(filter: string, limit: number): Promise<Found<Incident>> {
    const statuses = filter === "open" ? OPEN : [filter];
    const query = [
      ...statuses.map((status) => `statuses${ARR}=${status}`),
      `sort_by=${encodeURIComponent(filter === "resolved" ? "resolved_at:desc" : "urgency:desc,created_at:desc")}`,
      `limit=${limit}`,
    ];
    return this.rows(`/incidents?${query.join("&")}`, "incidents", incident);
  }
  async incident(id: string) {
    this.checkId(id);
    const { data, truncated } = await this.call("GET", `/incidents/${id}`);
    const found = incident(record(data)["incident"]);
    if (!found) throw new IncidentsError(`No incident ${id}.`);
    return { found, truncated };
  }
  /** The overview of an incident's timeline (triggers, acknowledgements, assignments, resolves), oldest first. */
  async entries(id: string, limit: number): Promise<Found<Entry>> {
    this.checkId(id);
    const found = await this.rows(
      `/incidents/${id}/log_entries?is_overview=true&limit=${limit}`,
      "log_entries",
      entry,
    );
    const sorted = found.items.toSorted((a, b) => a.when.localeCompare(b.when));
    return { ...found, items: sorted.slice(-limit) };
  }
  /** The newest notes, oldest first. */
  async notes(id: string, limit: number): Promise<Found<Note>> {
    this.checkId(id);
    const found = await this.rows(`/incidents/${id}/notes`, "notes", note);
    const sorted = found.items.toSorted((a, b) => a.when.localeCompare(b.when));
    return { ...found, more: found.more || sorted.length > limit, items: sorted.slice(-limit) };
  }
  /** Who is on call now, by escalation policy and level. */
  oncalls(limit: number): Promise<Found<OnCall>> {
    return this.rows(`/oncalls?earliest=true&limit=${limit}`, "oncalls", onCall);
  }

  private checkId(id: string) {
    if (!ID.test(id))
      throw new IncidentsError(`“${id}” is not an incident id such as Q2K8F1AB3C4D5.`);
  }
  /** Moves an incident to `status` (acknowledged or resolved); returns the status PagerDuty reports. */
  async setStatus(id: string, status: "acknowledged" | "resolved"): Promise<string> {
    this.checkId(id);
    const { data } = await this.call(
      "PUT",
      `/incidents/${id}`,
      { incident: { type: "incident_reference", status } },
      true,
    );
    return incident(record(data)["incident"])?.status ?? status;
  }
  /** Adds a note to an incident; returns the new note's id. */
  async addNote(id: string, content: string): Promise<string> {
    this.checkId(id);
    const { data } = await this.call("POST", `/incidents/${id}/notes`, { note: { content } }, true);
    return text(record(record(data)["note"])["id"]);
  }
}
