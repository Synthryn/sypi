/**
 * jardopi-memory — local vector memory.
 *
 * One `memory` tool (op: add | search | forget) plus a `context` hook that
 * auto-retrieves the top-k relevant notes each turn and prepends them — bounded
 * to top-k, never the whole store. Facts are namespaced by project slug (with a
 * shared `global` namespace), embedded with bge-small-en-v1.5, and stored in a
 * single sqlite-vec file under `~/.pi/agent/jardopi/memory/`. Nothing is ever
 * written into the user's repo (L3). The store/embedder are injected so the
 * whole surface is testable without a model download. A human-facing `/memory`
 * command (bare = list recent · `<query>` = search · `forget <id>` = delete)
 * shares the same store closure, so tool and command never diverge.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import {
  activeProfile,
  boardWithSeparator,
  cheapQuery,
  memoryAutoCaptureEnabled,
  memoryDreamEnabled,
  projectSlug,
  readProfile,
  stateDir,
} from "../../core/index.ts";
import { buildMemoryBoardRows, createMemoryBoard, type MemoryBoardAction } from "./board.ts";
import {
  captureSession,
  type CaptureOptions,
  type CheapQueryFn,
  type MessageLike as CaptureMessage,
} from "./capture.ts";
import {
  commandKey,
  errorSnippet,
  type FailureEvent,
  FailureStore,
  formatFailureHint,
  hashCommand,
  MAX_EVENTS,
  pairFailures,
} from "./failures.ts";
import {
  acquireDreamLock,
  DREAM_MIN_HOURS,
  DREAM_MIN_SESSIONS,
  DREAM_STALE_LOCK_MS,
  dreamConsolidate,
  dreamGateOpen,
  readDreamState,
  releaseDreamLock,
  writeDreamState,
} from "./dream.ts";
import {
  BGE_SMALL_DIM,
  type Embedder,
  type LocalEmbedderOptions,
  resolveEmbedder,
} from "./embed.ts";
import { sanitizeForInjection } from "./scan.ts";
import { HYBRID_FLOOR, MMR_LAMBDA, rankHybrid } from "./score.ts";
import {
  GLOBAL_NAMESPACE,
  type MemoryRecord,
  type MemorySource,
  type MemoryStore,
  type SearchHit,
  SqliteVecStore,
} from "./store.ts";

/** How many notes the context hook injects per turn. */
export const RETRIEVE_K = 3;
/** Minimum hybrid score for a note to be worth auto-injecting. */
export const INJECT_FLOOR = HYBRID_FLOOR;
/**
 * How many vector candidates to overfetch before hybrid reranking. A pool wider
 * than the final `k` gives BM25 real corpus statistics and lets MMR pick from
 * beyond the pure-vector top-k.
 */
export const CANDIDATE_POOL = 24;
/** Marks injected notes so they're recognizable in the transcript. */
export const MEMORY_MARKER = "⟦jardopi-memory⟧";
/** Session-entry customType for the post-compaction re-search injection. */
export const RESEARCH_TYPE = "jardopi.memory.research";
/** Message customType for an injected failure-recurrence hint. */
export const FAILURE_HINT_TYPE = "jardopi.memory.failure";
/** How many recent notes bare `/memory` lists. */
export const LIST_LIMIT = 10;
/** Result cap for `/memory <query>` (matches the tool's search default). */
export const SEARCH_K = 5;

export interface MemoryDeps {
  store: MemoryStore;
  embedder: Embedder;
}

/** The namespaces a project reads from: its own slug plus the global bucket. */
export function namespacesFor(cwd: string): string[] {
  return [projectSlug(cwd), GLOBAL_NAMESPACE];
}

function resolveNamespace(cwd: string, scope: "project" | "global" | undefined): string {
  return scope === "global" ? GLOBAL_NAMESPACE : projectSlug(cwd);
}

/**
 * The session's identifier for provenance: the session file's basename
 * without its `.jsonl` extension. Feature-detected defensively — ctx shape drifts
 * across Pi host versions, so a missing `sessionManager`/`getSessionFile` degrades
 * to `undefined` rather than throwing.
 */
export function sessionIdOf(ctx: { sessionManager?: unknown }): string | undefined {
  const sm = ctx.sessionManager;
  if (typeof sm !== "object" || sm === null) return undefined;
  const getFile = (sm as { getSessionFile?: unknown }).getSessionFile;
  if (typeof getFile !== "function") return undefined;
  try {
    const file: unknown = (getFile as () => unknown).call(sm);
    if (typeof file !== "string" || file === "") return undefined;
    const base = file.split("/").pop() ?? file;
    return base.replace(/\.jsonl$/, "");
  } catch {
    return undefined;
  }
}

export interface AddResult {
  id: string;
  namespace: string;
}

/** Embed and store one fact. Returns its id (for a later `forget`). */
export async function opAdd(
  deps: MemoryDeps,
  cwd: string,
  text: string,
  scope: "project" | "global" | undefined,
  source?: MemorySource,
): Promise<AddResult> {
  const namespace = resolveNamespace(cwd, scope);
  const [vector] = await deps.embedder.embedDocuments([text]);
  if (vector === undefined) throw new Error("embedder returned no vector");
  const id = randomUUID();
  const record: MemoryRecord = {
    id,
    namespace,
    text,
    createdAt: Date.now(),
    ...(source !== undefined ? { source } : {}),
  };
  deps.store.add(record, vector);
  return { id, namespace };
}

/** Optional hybrid-ranking knobs threaded through search/retrieve. */
export interface SearchOptions {
  /** Opt in to MMR diversity reranking (default off — preserves blend order). */
  mmr?: boolean;
  /** MMR relevance/diversity trade-off (default 0.7). */
  mmrLambda?: number;
  /** Reference time for recency decay (default `Date.now()`). */
  now?: number;
}

/**
 * Hybrid semantic search across the project + global namespaces: overfetch a
 * vector candidate pool, then rerank by the blended vector+BM25 score with
 * source weights and recency decay. No injection floor here — an
 * explicit search should surface whatever it can.
 */
export async function opSearch(
  deps: MemoryDeps,
  cwd: string,
  query: string,
  k: number,
  opts: SearchOptions = {},
): Promise<SearchHit[]> {
  const vector = await deps.embedder.embedQuery(query);
  const candidates = deps.store.search(namespacesFor(cwd), vector, Math.max(CANDIDATE_POOL, k));
  return rankHybrid(candidates, query, {
    k,
    now: opts.now ?? Date.now(),
    mmr: opts.mmr ?? false,
    mmrLambda: opts.mmrLambda ?? MMR_LAMBDA,
  });
}

/** Recent notes across the project + global namespaces, newest first, capped. */
export function opList(deps: MemoryDeps, cwd: string, limit: number): MemoryRecord[] {
  const notes = namespacesFor(cwd).flatMap((namespace) => deps.store.list(namespace));
  return notes.toSorted((a, b) => b.createdAt - a.createdAt).slice(0, Math.max(0, limit));
}

/** Forget one fact by id. */
export function opForget(deps: MemoryDeps, id: string): boolean {
  return deps.store.forget(id);
}

/** Provenance of a stored fact (op:why). */
export interface WhyResult {
  id: string;
  /** When the fact was written (ms epoch) — its `createdAt`. */
  timestamp: number;
  /** Write path that created it; "unknown" for an older fact with no source. */
  trigger: string;
  /** Session that produced it, when it was stamped. */
  sessionId?: string;
}

/**
 * Where a recalled fact came from — the stamped source, or "unknown" provenance
 * (still with its timestamp) for an older fact. `undefined` if no such id.
 * Serves ask-never-assume: introspect a recalled fact before acting on it.
 *
 * Scoped to the calling project's namespaces (its slug + `global`): a UUID that
 * belongs to another project's namespace reads back as not-found, so op:why can't
 * be used to probe provenance across the namespace boundary the rest of the store
 * enforces.
 */
export function opWhy(deps: MemoryDeps, cwd: string, id: string): WhyResult | undefined {
  const record = deps.store.get(id);
  if (record === undefined) return undefined;
  if (!namespacesFor(cwd).includes(record.namespace)) return undefined;
  const sessionId = record.source?.sessionId;
  return {
    id: record.id,
    timestamp: record.createdAt,
    trigger: record.source?.trigger ?? "unknown",
    ...(sessionId !== undefined ? { sessionId } : {}),
  };
}

/**
 * Top-k notes above the hybrid injection floor for the current turn's query.
 * Overfetches a vector candidate pool, then reranks by the blended
 * vector+BM25 score (source-weighted, recency-decayed) and keeps only the ones
 * that clear {@link INJECT_FLOOR}. All local — no per-turn token cost.
 */
export async function retrieve(
  deps: MemoryDeps,
  cwd: string,
  query: string,
  k: number,
  opts: SearchOptions = {},
): Promise<SearchHit[]> {
  const namespaces = namespacesFor(cwd);
  if (deps.store.count(namespaces) === 0) return [];
  const vector = await deps.embedder.embedQuery(query);
  const candidates = deps.store.search(namespaces, vector, Math.max(CANDIDATE_POOL, k));
  return rankHybrid(candidates, query, {
    k,
    floor: INJECT_FLOOR,
    now: opts.now ?? Date.now(),
    mmr: opts.mmr ?? false,
    mmrLambda: opts.mmrLambda ?? MMR_LAMBDA,
  });
}

interface MessageLike {
  role: string;
}

function textOfParts(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
    ) {
      parts.push((part as { text: string }).text);
    }
  }
  return parts.join("\n");
}

/** The most recent user message's text, or "" if none. */
export function lastUserText(messages: readonly MessageLike[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message === undefined || message.role !== "user") continue;
    if (!("content" in message)) continue;
    return textOfParts((message as { content: unknown }).content);
  }
  return "";
}

/** Render retrieved notes as an injected user message body. */
export function formatInjection(hits: readonly SearchHit[]): string {
  const lines = hits.map((hit) => `- ${hit.text}`);
  return `${MEMORY_MARKER} Relevant saved notes:\n${lines.join("\n")}`;
}

const parameters = Type.Object({
  op: Type.Union(
    [Type.Literal("add"), Type.Literal("search"), Type.Literal("forget"), Type.Literal("why")],
    {
      description:
        "add: save a note · search: recall notes · forget: delete a note by id · " +
        "why: show where a recalled note came from (session, time, trigger)",
    },
  ),
  text: Type.Optional(Type.String({ description: "The note to save (op:add)" })),
  query: Type.Optional(Type.String({ description: "What to recall (op:search)" })),
  id: Type.Optional(
    Type.String({ description: "Note id to delete (op:forget) or trace (op:why)" }),
  ),
  scope: Type.Optional(
    Type.Union([Type.Literal("project"), Type.Literal("global")], {
      description: "add scope: project-local (default) or global (all projects)",
    }),
  ),
  k: Type.Optional(Type.Number({ description: "Max results (op:search, default 5)" })),
});

interface MemoryDetails {
  op: string;
  count?: number;
  id?: string;
  namespace?: string;
}

function ok(
  text: string,
  details: MemoryDetails,
): {
  content: Array<{ type: "text"; text: string }>;
  details: MemoryDetails;
} {
  return { content: [{ type: "text", text }], details };
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

/** One compact line per note: id + text. Shared by /memory list + search. */
function formatMemoryLine(note: { id: string; text: string }): string {
  return `${note.id}  ${note.text}`;
}

/** Render provenance for op:why: trigger · session · ISO timestamp. */
function formatWhy(why: WhyResult): string {
  const when = new Date(why.timestamp).toISOString();
  return `origin: ${why.trigger} · session ${why.sessionId ?? "unknown"} · ${when}`;
}

/**
 * Boundary auto-capture wiring. Injected so tests drive a fake
 * `cheapQuery` and gate without a real LLM child or a real profile. `enabled`
 * is re-read per boundary so a mid-session profile switch takes effect.
 */
export interface CaptureConfig {
  cheapQuery: CheapQueryFn;
  enabled: (cwd: string) => boolean;
  now?: () => number;
}

/**
 * Grow the store at session boundaries. A rolling buffer records the transcript
 * seen by the `context` hook each turn (zero extra token cost — it only reads
 * what Pi already assembled); at `session_shutdown` and `session_before_compact`
 * that buffer is handed to {@link captureSession}, which runs ONE cheap-LLM
 * extraction, dedups, and stores. Off unless `enabled(cwd)` returns true.
 */
function wireCapture(
  pi: ExtensionAPI,
  getDeps: () => Promise<MemoryDeps>,
  capture: CaptureConfig,
): void {
  let recent: readonly CaptureMessage[] = [];
  // A second `context` handler (registered after retrieval's) only observes —
  // it never patches messages, so it can't disturb injection order.
  pi.on("context", (event, _ctx) => {
    recent = event.messages as readonly CaptureMessage[];
    return undefined;
  });
  const runCapture = async (
    ctx: { cwd: string; sessionManager?: unknown },
    trigger: string,
  ): Promise<void> => {
    if (!capture.enabled(ctx.cwd) || recent.length === 0) return;
    try {
      const deps = await getDeps();
      const sessionId = sessionIdOf(ctx);
      const source: MemorySource = {
        trigger,
        ...(sessionId !== undefined ? { sessionId } : {}),
      };
      const opts: CaptureOptions = {
        source,
        ...(capture.now === undefined ? {} : { now: capture.now }),
      };
      await captureSession(deps, capture.cheapQuery, ctx.cwd, recent, opts);
    } catch {
      // Best-effort — capture must never break a shutdown or a compaction.
    }
  };
  pi.on("session_before_compact", async (_event, ctx) => {
    await runCapture(ctx, "capture:before_compact");
  });
  pi.on("session_shutdown", async (_event, ctx) => {
    await runCapture(ctx, "capture:shutdown");
  });
}

/**
 * Dream consolidation wiring. Injected so tests drive a fake `cheapQuery`,
 * a controlled clock, and relaxed gate/lock thresholds without a real LLM child.
 * Unset tunables fall back to the module defaults. `enabled` is re-read per
 * boundary so a mid-session profile switch takes effect.
 */
export interface DreamConfig {
  cheapQuery: CheapQueryFn;
  enabled: (cwd: string) => boolean;
  now?: () => number;
  minHours?: number;
  minSessions?: number;
  staleLockMs?: number;
}

/**
 * Curate the store at a session boundary. On `session_shutdown` (one per
 * session) the persisted session counter ticks up; a run fires only when BOTH
 * gates open — enough wall-clock hours AND enough sessions since the last run —
 * and only after the stale-aware lock is taken, so two passes never overlap. On
 * success the counter resets and `lastRunAt` advances. Off unless `enabled(cwd)`.
 * State + lock live under `~/.pi/agent/jardopi/memory/` (L3).
 */
function wireDream(pi: ExtensionAPI, getDeps: () => Promise<MemoryDeps>, dream: DreamConfig): void {
  const now = dream.now ?? Date.now;
  const minHours = dream.minHours ?? DREAM_MIN_HOURS;
  const minSessions = dream.minSessions ?? DREAM_MIN_SESSIONS;
  const staleLockMs = dream.staleLockMs ?? DREAM_STALE_LOCK_MS;
  pi.on("session_shutdown", async (_event, ctx) => {
    if (!dream.enabled(ctx.cwd)) return;
    try {
      const dir = stateDir("memory");
      const statePath = join(dir, "dream-state.json");
      const lockPath = join(dir, "dream.lock");
      const nowMs = now();
      const state = readDreamState(statePath);
      // Tick the session counter every boundary, even when the gate stays shut.
      const ticked = { lastRunAt: state.lastRunAt, sessionsSinceRun: state.sessionsSinceRun + 1 };
      writeDreamState(statePath, ticked);
      if (!dreamGateOpen(ticked, nowMs, { minHours, minSessions })) return;
      if (!acquireDreamLock(lockPath, nowMs, staleLockMs)) return;
      try {
        const deps = await getDeps();
        await dreamConsolidate(deps, dream.cheapQuery, namespacesFor(ctx.cwd), { now });
        writeDreamState(statePath, { lastRunAt: now(), sessionsSinceRun: 0 });
      } finally {
        releaseDreamLock(lockPath);
      }
    } catch {
      // Best-effort — dream must never break a shutdown.
    }
  });
}

/**
 * Failure-memory wiring. Injected so tests drive a controlled clock and a
 * temp-path store. Always wired — standing cost is ~0 and no LLM is involved: a
 * `tool_result` hook logs each call, a boundary pairs failures with the fix that
 * followed and persists terse lessons, and a `tool_call` hook injects one short
 * hint when a known-bad command recurs (never blocks). `now` seams the clock.
 */
export interface FailureConfig {
  store: FailureStore;
  now?: () => number;
}

function wireFailures(pi: ExtensionAPI, failures: FailureConfig): void {
  const now = failures.now ?? Date.now;
  const { store } = failures;
  let events: FailureEvent[] = [];
  let seq = 0;
  // Hint each known-bad hash at most once per session, so a stubborn re-run is
  // reminded once, not spammed.
  const hinted = new Set<string>();

  // Log every tool result (zero LLM cost — a normalize + sha256 + push). Failures
  // carry a terse error snippet; successes are the fix candidates for pairing.
  pi.on("tool_result", (event, _ctx) => {
    try {
      const key = commandKey(event.toolName, event.input);
      const seqNo = seq;
      seq += 1;
      events.push({
        toolName: event.toolName,
        key,
        hash: hashCommand(key),
        isError: event.isError,
        error: event.isError ? errorSnippet(event.content) : "",
        seq: seqNo,
      });
      if (events.length > MAX_EVENTS) events = events.slice(-MAX_EVENTS);
    } catch {
      // Best-effort bookkeeping — never disturb a tool result.
    }
    return undefined;
  });

  // Inject a hint ONLY when the proposed command's hash is a known past failure.
  pi.on("tool_call", (event, ctx) => {
    try {
      const hash = hashCommand(commandKey(event.toolName, event.input));
      if (hinted.has(hash)) return undefined;
      const lesson = store.lookup(projectSlug(ctx.cwd), hash);
      if (lesson === undefined) return undefined; // novel command — inject nothing
      hinted.add(hash);
      pi.sendMessage({
        customType: FAILURE_HINT_TYPE,
        content: formatFailureHint(lesson),
        display: false,
        details: undefined,
      });
    } catch {
      // Best-effort — a hint must never block or break a tool call.
    }
    return undefined; // never block execution
  });

  // Pair + persist at the boundary the capture pass already owns. `unpaired`
  // failures are re-seeded so a fix that lands after a compaction still pairs.
  const flush = (cwd: string): void => {
    try {
      const { lessons, unpaired } = pairFailures(events);
      events = unpaired;
      store.record(projectSlug(cwd), lessons, now());
    } catch {
      // Best-effort — failure memory must never break a boundary.
    }
  };
  pi.on("session_before_compact", (_event, ctx) => {
    flush(ctx.cwd);
  });
  pi.on("session_shutdown", (_event, ctx) => {
    flush(ctx.cwd);
  });
}

/** Wire the `memory` tool + `/memory` command + context hook onto Pi, using injected deps. */
export function registerMemory(
  pi: ExtensionAPI,
  getDeps: () => Promise<MemoryDeps>,
  capture?: CaptureConfig,
  dream?: DreamConfig,
  failures?: FailureConfig,
): void {
  pi.registerTool({
    name: "memory",
    label: "Memory",
    description:
      "Local vector memory. op:add saves a note (scope project|global); " +
      "op:search recalls notes by meaning; op:forget deletes a note by id. " +
      "Relevant notes are also auto-injected into context each turn.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const deps = await getDeps();
      if (params.op === "add") {
        if (params.text === undefined || params.text.trim() === "") {
          return fail("op:add requires non-empty text");
        }
        const sessionId = sessionIdOf(ctx);
        const source: MemorySource = {
          trigger: "manual",
          ...(sessionId !== undefined ? { sessionId } : {}),
        };
        const { id, namespace } = await opAdd(deps, ctx.cwd, params.text, params.scope, source);
        return ok(`saved to ${namespace} (id ${id})`, { op: "add", id, namespace });
      }
      if (params.op === "why") {
        if (params.id === undefined || params.id.trim() === "") {
          return fail("op:why requires an id");
        }
        const why = opWhy(deps, ctx.cwd, params.id);
        if (why === undefined) return fail(`no note with id ${params.id}`);
        return ok(formatWhy(why), { op: "why", id: why.id });
      }
      if (params.op === "search") {
        if (params.query === undefined || params.query.trim() === "") {
          return fail("op:search requires a query");
        }
        // Search results enter model context too — scan them like an injection.
        const hits = sanitizeForInjection(
          await opSearch(deps, ctx.cwd, params.query, params.k ?? 5),
        );
        const body =
          hits.length === 0
            ? "no matching notes"
            : hits.map((hit) => `${hit.score.toFixed(2)}  ${hit.id}  ${hit.text}`).join("\n");
        return ok(body, { op: "search", count: hits.length });
      }
      if (params.id === undefined || params.id.trim() === "") {
        return fail("op:forget requires an id");
      }
      const removed = opForget(deps, params.id);
      return ok(removed ? `forgot ${params.id}` : `no note with id ${params.id}`, {
        op: "forget",
        count: removed ? 1 : 0,
      });
    },
  });

  // Human-facing /memory — shares the one `getDeps` closure (same store/db) with
  // the tool above, so command and tool never diverge. Bare and
  // `<query>` forms open a Convention-A board (L10 boardOnEnterStandard):
  // Enter views a row's full text, `f` forgets it directly. `forget
  // <id>` (an explicit id argument is not ambiguous) stays a direct fast path,
  // unchanged, in both TUI and headless contexts. Non-TUI/no-UI falls back to
  // the pre-existing plain-text notify dump for all three forms.
  pi.registerCommand("memory", {
    description: "List, search, or forget memories: /memory [<query> | forget <id>]",
    handler: async (args, ctx): Promise<void> => {
      const trimmed = args.trim();
      const deps = await getDeps();
      const [keyword, ...rest] = trimmed.split(/\s+/);
      if (keyword?.toLowerCase() === "forget") {
        const id = rest.join(" ").trim();
        if (id === "") {
          ctx.ui.notify("usage: /memory forget <id>", "error");
          return;
        }
        const removed = opForget(deps, id);
        ctx.ui.notify(removed ? `forgot ${id}` : `no note with id ${id}`, "info");
        return;
      }
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        if (trimmed === "") {
          const notes = opList(deps, ctx.cwd, LIST_LIMIT);
          ctx.ui.notify(
            notes.length === 0 ? "no memories" : notes.map(formatMemoryLine).join("\n"),
            "info",
          );
          return;
        }
        const hits = await opSearch(deps, ctx.cwd, trimmed, SEARCH_K);
        ctx.ui.notify(
          hits.length === 0 ? "no matching notes" : hits.map(formatMemoryLine).join("\n"),
          "info",
        );
        return;
      }
      const rows: MemoryRecord[] | SearchHit[] =
        trimmed === ""
          ? opList(deps, ctx.cwd, LIST_LIMIT)
          : await opSearch(deps, ctx.cwd, trimmed, SEARCH_K);
      if (rows.length === 0) {
        ctx.ui.notify(trimmed === "" ? "no memories" : "no matching notes", "info");
        return;
      }
      // `overlay:false` places the board in place of the
      // editor, like native `/model`, instead of a centered floating pane.
      const action = await ctx.ui.custom<MemoryBoardAction | undefined>(
        (_tui, _theme, _keybindings, done) =>
          boardWithSeparator(
            createMemoryBoard(buildMemoryBoardRows(rows), getSelectListTheme(), done),
          ),
        { overlay: false },
      );
      if (action === undefined) return;
      if (action.kind === "view") {
        const row = rows.find((note) => note.id === action.id);
        ctx.ui.notify(row?.text ?? `no note with id ${action.id}`, "info");
        return;
      }
      const removed = opForget(deps, action.id);
      ctx.ui.notify(removed ? `forgot ${action.id}` : `no note with id ${action.id}`, "info");
    },
  });

  pi.on("context", async (event, ctx) => {
    try {
      const query = lastUserText(event.messages);
      if (query.trim() === "") return undefined;
      const deps = await getDeps();
      const hits = await retrieve(deps, ctx.cwd, query, RETRIEVE_K);
      if (hits.length === 0) return undefined;
      // Injection-time prompt-injection scan (scan.ts): a poisoned note becomes
      // a [BLOCKED: <class>] placeholder here; the on-disk store is untouched.
      return {
        messages: [
          {
            role: "user",
            content: formatInjection(sanitizeForInjection(hits)),
            timestamp: Date.now(),
          },
          ...event.messages,
        ],
      };
    } catch {
      // Memory is best-effort context — never break a turn if it fails.
      return undefined;
    }
  });

  // Post-compaction re-search. A lossy summary can drop facts that are
  // still in the durable store; opt-in via `memory.reSearch`, run the SAME
  // `retrieve()` against the fresh summary (the new leading context) and inject
  // the recovered notes so they're back next turn. Only fires at compaction
  // time (not per-turn), so the default path pays nothing new.
  const reSearchEnabled = readProfile(activeProfile())?.memory?.reSearch ?? false;
  pi.on("session_compact", async (event, ctx) => {
    if (!reSearchEnabled) return;
    try {
      const summary = event.compactionEntry.summary;
      if (summary.trim() === "") return;
      const deps = await getDeps();
      const hits = await retrieve(deps, ctx.cwd, summary, RETRIEVE_K);
      if (hits.length === 0) return;
      pi.sendMessage({
        customType: RESEARCH_TYPE,
        content: formatInjection(sanitizeForInjection(hits)),
        display: false,
        details: undefined,
      });
    } catch {
      // Best-effort recovery — never break the post-compaction turn.
    }
  });

  // Auto-capture is opt-in; only wire the boundary hooks when configured.
  if (capture !== undefined) wireCapture(pi, getDeps, capture);
  // Dream consolidation is opt-in; only wire the boundary hook when configured.
  if (dream !== undefined) wireDream(pi, getDeps, dream);
  // Failure memory is always on — ~0 standing cost, no LLM. Tests inject a
  // temp-path store + clock; production defaults to the shared memory dir (L3).
  wireFailures(
    pi,
    failures ?? { store: new FailureStore(join(stateDir("memory"), "failures.json")) },
  );
}

/**
 * Default peer specifier the local-embedder opt-in dynamic-imports. It is
 * NOT a jardopi dependency — the user installs a module of this name that exports
 * `createEmbedder(): Embedder`, or overrides the name via `memory.localEmbedder.module`.
 * Absent (the default) → the import throws → the store keeps the fastembed embedder.
 */
export const DEFAULT_LOCAL_EMBEDDER_MODULE = "jardopi-local-embedder";
/** Conservative resident-footprint estimate for a small local embedder (256 MiB). */
export const DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES = 256 * 1024 * 1024;

/**
 * Read the opt-in local-embedder config from the active profile, or `undefined`
 * when unset (the default → fastembed). The `memory.localEmbedder` key is not yet
 * in core's profile schema, so it is read defensively via `unknown` narrowing
 * (same pattern as the `verify` key). Accepts `true` (use defaults) or
 * `{ module?, footprintMb? }` to point at a peer and declare its footprint.
 */
export function localEmbedderOptions(cwd?: string): LocalEmbedderOptions | undefined {
  const mem: unknown = readProfile(activeProfile(cwd))?.memory;
  if (typeof mem !== "object" || mem === null) return undefined;
  const raw = (mem as { localEmbedder?: unknown }).localEmbedder;
  if (raw === undefined || raw === false) return undefined;
  let moduleSpec = DEFAULT_LOCAL_EMBEDDER_MODULE;
  let footprintBytes = DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES;
  if (typeof raw === "object" && raw !== null) {
    const cfg = raw as { module?: unknown; footprintMb?: unknown };
    if (typeof cfg.module === "string" && cfg.module !== "") moduleSpec = cfg.module;
    if (
      typeof cfg.footprintMb === "number" &&
      Number.isFinite(cfg.footprintMb) &&
      cfg.footprintMb > 0
    ) {
      footprintBytes = cfg.footprintMb * 1024 * 1024;
    }
  } else if (raw !== true) {
    return undefined;
  }
  return { load: async () => import(moduleSpec), footprintBytes, expectedDim: BGE_SMALL_DIM };
}

let cached: Promise<MemoryDeps> | undefined;

function realDeps(): Promise<MemoryDeps> {
  cached ??= (async () => {
    const store = SqliteVecStore.open(join(stateDir("memory"), "memory.db"), BGE_SMALL_DIM);
    // Off by default: `localEmbedderOptions()` is `undefined` unless opted in, so
    // `resolveEmbedder` returns the fastembed embedder with zero extra work.
    const embedder = await resolveEmbedder(localEmbedderOptions());
    return { store, embedder };
  })();
  return cached;
}

export default function (pi: ExtensionAPI): void {
  // Auto-capture grows the store; dream curates it. Both read
  // their memory profile toggle live (OFF by default) and use core's cheapest-
  // authed one-shot LLM.
  registerMemory(
    pi,
    realDeps,
    {
      cheapQuery,
      enabled: (cwd) => memoryAutoCaptureEnabled(readProfile(activeProfile(cwd))),
    },
    {
      cheapQuery,
      enabled: (cwd) => memoryDreamEnabled(readProfile(activeProfile(cwd))),
    },
  );
}
