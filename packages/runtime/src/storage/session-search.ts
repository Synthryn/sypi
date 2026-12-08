import type { DatabaseSync } from "node:sqlite";

/** What a search looks at unless the run's settings say otherwise: the newest sessions of a profile, and the most records read from each. */
export const SESSION_SEARCH_SESSIONS = 400;
export const SESSION_SEARCH_RECORDS = 4000;
/** Default bytes a search result may take; a `budget` query overrides it within `SESSION_SEARCH_BUDGET_RANGE`. */
export const SESSION_SEARCH_BUDGET = 16 * 1024;
export const SESSION_SEARCH_BUDGET_RANGE = { min: 256, max: 64 * 1024 } as const;

/** The scan bounds and output budget a run was admitted with (the `addresses.sessionSearch*` settings). */
export interface SessionSearchLimits {
  readonly sessions: number;
  readonly records: number;
  readonly budget: number;
}
/** Most hits a search keeps; the caller pages inside them. */
export const SESSION_SEARCH_HITS = 2000;
const SNIPPET_CHARS = 240;

export interface SessionSearchRequest {
  /** Terms that must all appear, case-insensitively, in a message or a tool call. */
  readonly query?: string;
  /** Only sessions that started at or after / before this time (ms since the epoch). */
  readonly sinceMs?: number;
  readonly untilMs?: number;
  /** Only calls to this tool; `toolArg` narrows them to calls whose arguments contain it. */
  readonly tool?: string;
  readonly toolArg?: string;
  /** Only sessions whose working directory contains this text. */
  readonly project?: string;
  /** Scan bounds; the run's settings, defaulting to the constants above. */
  readonly maxSessions?: number;
  readonly maxRecords?: number;
  /** Most hits kept; defaults to `SESSION_SEARCH_HITS`. */
  readonly maxHits?: number;
}

export interface SessionSearchHit {
  readonly sessionId: string;
  readonly kind: "user" | "assistant" | "tool";
  readonly text: string;
}

export interface SessionSearchTotals {
  readonly sessions: number;
  readonly messages: number;
  readonly toolCalls: number;
}

export interface SessionSearchResult {
  readonly hits: readonly SessionSearchHit[];
  readonly sessions: number;
  /** Each count over the sessions that passed the filters; `tool` counts calls, the rest sessions, messages and calls. */
  readonly byTool: Readonly<Record<string, number>>;
  readonly byDay: Readonly<Record<string, SessionSearchTotals>>;
  readonly byModel: Readonly<Record<string, SessionSearchTotals>>;
  readonly byProject: Readonly<Record<string, SessionSearchTotals>>;
  /** A session or record limit cut the scan short. */
  readonly truncated: boolean;
}

export interface SessionSearchRow {
  readonly session_id: string;
  readonly created_at: string | null;
  readonly state_json: string | null;
}

export interface SessionSearchRecord {
  readonly kind: string;
  readonly content_json: string;
  readonly provider_id: string | null;
  readonly opaque_json: string | null;
}

/** Where a search reads from: the newest sessions of one profile, and one session's records. */
export interface SessionSearchSource {
  sessions(limit: number): readonly SessionSearchRow[] | Promise<readonly SessionSearchRow[]>;
  records(
    sessionId: string,
    limit: number,
  ): readonly SessionSearchRecord[] | Promise<readonly SessionSearchRecord[]>;
}

/** Hides secrets in text; matching and snippets both see only what it returns. */
export type SessionSearchMask = (text: string) => string;

/** A session of this profile: homed on it, or a legacy one whose id is the profile's. */
const SESSIONS = `SELECT c.session_id, h.created_at, h.state_json FROM (
    SELECT session_id FROM session_home_v2
      WHERE runtime_id = ? AND history_id = ? AND home_profile_id = ?
    UNION SELECT ?
  ) c
  LEFT JOIN session_home_v2 h
    ON h.runtime_id = ? AND h.history_id = ? AND h.session_id = c.session_id
  ORDER BY h.created_at DESC, c.session_id LIMIT ?`;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseJson(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Tool calls in a provider's assistant history: provider shapes differ, so any object with a name and arguments. */
function toolCallsOf(value: unknown, out: { name: string; args: string }[]): void {
  if (Array.isArray(value)) {
    for (const item of value) toolCallsOf(item, out);
    return;
  }
  if (!isObject(value)) return;
  const call = isObject(value["function"]) ? value["function"] : value;
  const args = call["arguments"] ?? call["input"] ?? call["args"];
  if (typeof call["name"] === "string" && args !== undefined) {
    out.push({
      name: call["name"],
      args: typeof args === "string" ? args : JSON.stringify(args),
    });
    return;
  }
  for (const item of Object.values(value)) toolCallsOf(item, out);
}

/** `text` is already masked: a cut can never leave part of a secret. */
function snippet(text: string, terms: readonly string[]): string {
  const flat = text.replace(/\s+/g, " ");
  const lower = flat.toLowerCase();
  const at = terms.length === 0 ? 0 : Math.max(0, lower.indexOf(terms[0] as string) - 60);
  return `${at > 0 ? "…" : ""}${flat.slice(at, at + SNIPPET_CHARS)}${flat.length > at + SNIPPET_CHARS ? "…" : ""}`;
}

const bump = (map: Record<string, SessionSearchTotals>, key: string, add: SessionSearchTotals) => {
  const had = map[key] ?? { sessions: 0, messages: 0, toolCalls: 0 };
  map[key] = {
    sessions: had.sessions + add.sessions,
    messages: had.messages + add.messages,
    toolCalls: had.toolCalls + add.toolCalls,
  };
};

/** One session's records of one profile, oldest first. */
export const SESSION_RECORDS_QUERY = `SELECT kind, content_json, provider_id, opaque_json FROM conversation_records_v1
  WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND profile_id = ?
    AND kind IN ('user-message', 'assistant-message')
  ORDER BY length(sequence), sequence LIMIT ?`;

/** The reads a search makes, over the journal database; the profile's index orders the records, so a limit bounds the scan. */
export function sqliteSessionSource(
  database: DatabaseSync,
  scope: { readonly runtimeId: string; readonly historyId: string },
  profileId: string,
): {
  sessions(limit: number): SessionSearchRow[];
  records(id: string, limit: number): SessionSearchRecord[];
} {
  return {
    sessions: (limit) =>
      database
        .prepare(SESSIONS)
        .all(
          scope.runtimeId,
          scope.historyId,
          profileId,
          profileId,
          scope.runtimeId,
          scope.historyId,
          limit,
        ) as unknown as SessionSearchRow[],
    records: (sessionId, limit) =>
      database
        .prepare(SESSION_RECORDS_QUERY)
        .all(
          scope.runtimeId,
          scope.historyId,
          sessionId,
          profileId,
          limit,
        ) as unknown as SessionSearchRecord[],
  };
}

/**
 * Scans the newest sessions of `profileId` that are not private and pass the time and project
 * filters. There is no text index over the journal, so the scan is bounded by session and record
 * counts rather than by the store's size. A session's time is when it started; one recorded
 * before sessions were timed has none and is left out of any time window. A term must appear in
 * the text as `mask` leaves it, so a hit or its absence never tells whether a hidden secret
 * contains the term.
 */
export async function searchSessions(
  source: SessionSearchSource,
  request: SessionSearchRequest,
  mask: SessionSearchMask,
): Promise<SessionSearchResult> {
  const terms = (request.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const tool = request.tool?.toLowerCase();
  const toolArg = request.toolArg?.toLowerCase();
  const project = request.project?.toLowerCase();
  const maxSessions = request.maxSessions ?? SESSION_SEARCH_SESSIONS;
  const maxRecords = request.maxRecords ?? SESSION_SEARCH_RECORDS;
  const maxHits = request.maxHits ?? SESSION_SEARCH_HITS;
  const rows = await source.sessions(maxSessions + 1);
  let truncated = rows.length > maxSessions;
  const hits: SessionSearchHit[] = [];
  const byTool: Record<string, number> = {};
  const byDay: Record<string, SessionSearchTotals> = {};
  const byModel: Record<string, SessionSearchTotals> = {};
  const byProject: Record<string, SessionSearchTotals> = {};
  const addHit = (hit: SessionSearchHit) => {
    if (hits.length >= maxHits) truncated = true;
    else hits.push(hit);
  };
  let sessions = 0;
  for (const row of rows.slice(0, maxSessions)) {
    const state = parseJson(row.state_json);
    const fields = isObject(state) ? state : {};
    // A session started while private is never read, whatever else the search asks.
    if (fields["private"] === true) continue;
    const startedAt = row.created_at === null ? undefined : Date.parse(row.created_at);
    if (
      (request.sinceMs !== undefined || request.untilMs !== undefined) &&
      (startedAt === undefined ||
        Number.isNaN(startedAt) ||
        (request.sinceMs !== undefined && startedAt < request.sinceMs) ||
        (request.untilMs !== undefined && startedAt >= request.untilMs))
    )
      continue;
    const cwd = typeof fields["cwd"] === "string" ? fields["cwd"] : undefined;
    if (project !== undefined && !(cwd ?? "").toLowerCase().includes(project)) continue;
    const stored = await source.records(row.session_id, maxRecords + 1);
    if (stored.length === 0) continue;
    if (stored.length > maxRecords) truncated = true;
    let messages = 0;
    let calls = 0;
    let model = isObject(fields["model"]) ? fields["model"]["modelReference"] : undefined;
    for (const record of stored.slice(0, maxRecords)) {
      const role = record.kind === "user-message" ? "user" : "assistant";
      messages++;
      const content = parseJson(record.content_json);
      const text = isObject(content) && typeof content["text"] === "string" ? content["text"] : "";
      if (role === "assistant") {
        if (typeof model !== "string" && record.provider_id !== null) model = record.provider_id;
        const found: { name: string; args: string }[] = [];
        toolCallsOf(parseJson(record.opaque_json), found);
        for (const call of found) {
          calls++;
          byTool[call.name] = (byTool[call.name] ?? 0) + 1;
          // A cheap pass on the stored text finds candidates; the verdict comes from the masked text.
          const lower = `${call.name} ${call.args}`.toLowerCase();
          const wanted =
            tool === undefined
              ? terms.length > 0
              : call.name.toLowerCase() === tool &&
                (toolArg === undefined || call.args.toLowerCase().includes(toolArg));
          if (!wanted || !terms.every((term) => lower.includes(term))) continue;
          const args = mask(call.args);
          const line = `${call.name} ${args}`;
          const masked = line.toLowerCase();
          if (
            terms.every((term) => masked.includes(term)) &&
            (toolArg === undefined || args.toLowerCase().includes(toolArg))
          )
            addHit({ sessionId: row.session_id, kind: "tool", text: snippet(line, terms) });
        }
      }
      if (tool === undefined && terms.length > 0) {
        const lower = text.toLowerCase();
        if (terms.every((term) => lower.includes(term))) {
          const masked = mask(text);
          const maskedLower = masked.toLowerCase();
          if (terms.every((term) => maskedLower.includes(term)))
            addHit({ sessionId: row.session_id, kind: role, text: snippet(masked, terms) });
        }
      }
    }
    sessions++;
    const add = { sessions: 1, messages, toolCalls: calls };
    bump(byDay, row.created_at?.slice(0, 10) ?? "unknown", add);
    bump(byModel, typeof model === "string" ? model : "unknown", add);
    bump(byProject, cwd ?? "unknown", add);
  }
  return { hits, sessions, byTool, byDay, byModel, byProject, truncated };
}
