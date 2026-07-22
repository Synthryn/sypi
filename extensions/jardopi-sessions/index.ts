/**
 * jardopi-sessions — session-lifecycle commands + auto-naming.
 *
 * `/history` lists this project's prior session files (most-recent first) on a
 * Convention-A board and resumes the chosen one via Pi's native session switch.
 * Named `/history` rather than `/sessions` to avoid a near-miss collision with
 * Pi's own singular `/session` command and session-lifecycle vocabulary.
 *
 * `/exit` is an exact alias for the built-in `/quit`, driving the identical
 * teardown via `ctx.shutdown()` (Pi's supported "graceful shutdown and exit"
 * action, wired to the same quit path).
 *
 * Auto-naming replaces Pi's unhideable native `/name` workflow: after the first
 * completed turn of a new, still-unnamed session, a fire-and-forget completion
 * on the cheapest reachable model (preferring subscription-OAuth providers, then
 * OpenRouter) derives a short title and sets it via `pi.setSessionName`. It runs
 * at most once per session, never renames a session the user already named, and
 * routes through Pi's own auth/headers (L6 — first-party identity, never
 * hand-rolled). If no cheap model is reachable it silently skips.
 *
 * Read-only: past sessions are Pi's JSONL transcript files on disk. The
 * read-only `ctx.sessionManager` has no `list()`, and Pi does not re-export its
 * session-dir/parse helpers, so this extension enumerates and parses the files
 * itself with node:fs — defensively: unreadable/corrupt files are skipped, never
 * thrown. Nothing is written to disk; state stays Pi-native.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  complete,
  type Api,
  type AssistantMessage,
  type Context,
  type Message,
  type Model,
  type ProviderStreamOptions,
} from "@earendil-works/pi-ai/compat";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type { Component, SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import { clampLines, isStaleContextError, mountBoard } from "../../core/index.ts";

/** A one-line summary of a past session — enough to browse and resume it. */
export interface SessionSummary {
  /** Session id from the file header, or the filename stem when absent. */
  id: string;
  /** Absolute path to the session JSONL file (what `resume` switches to). */
  path: string;
  /** File modification time (epoch ms) — the most-recent-first sort key. */
  mtimeMs: number;
  /** First user prompt, whitespace-collapsed and truncated, or a placeholder. */
  title: string;
  /** Number of message entries in the transcript. */
  messageCount: number;
}

const TITLE_MAX = 72;

/** Parse JSONL into plain object records, skipping blank or corrupt lines. */
function parseRecords(content: string): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    try {
      const value: unknown = JSON.parse(trimmed);
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        records.push(value as Record<string, unknown>);
      }
    } catch {
      // Corrupt line — skip it, keep reading the rest of the transcript.
    }
  }
  return records;
}

/** Pull display text out of a message `content` field (string or block array). */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const record = block as Record<string, unknown>;
    if (record["type"] === "text" && typeof record["text"] === "string") {
      parts.push(record["text"]);
    }
  }
  return parts.join(" ");
}

/** First user prompt across message records, normalized to a single line. */
function firstUserPrompt(messages: readonly Record<string, unknown>[]): string | undefined {
  for (const entry of messages) {
    const message = entry["message"];
    if (typeof message !== "object" || message === null) continue;
    const record = message as Record<string, unknown>;
    if (record["role"] !== "user") continue;
    const text = contentText(record["content"]).replace(/\s+/g, " ").trim();
    if (text !== "") return text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX - 1)}…` : text;
  }
  return undefined;
}

/**
 * Summarize one session file. Returns undefined for anything that is not a
 * readable session transcript (missing file, no header, all-corrupt) so the
 * caller can skip it silently.
 */
export function summarizeSessionFile(path: string): SessionSummary | undefined {
  let mtimeMs: number;
  let content: string;
  try {
    mtimeMs = statSync(path).mtimeMs;
    content = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  const records = parseRecords(content);
  const header = records.find((record) => record["type"] === "session");
  const messages = records.filter((record) => record["type"] === "message");
  if (header === undefined && messages.length === 0) return undefined;
  const headerId = header?.["id"];
  const id =
    typeof headerId === "string" && headerId !== ""
      ? headerId
      : basename(path).replace(/\.jsonl$/, "");
  return {
    id,
    path,
    mtimeMs,
    title: firstUserPrompt(messages) ?? "(no prompt)",
    messageCount: messages.length,
  };
}

/**
 * Enumerate session files in `dir` as summaries, most-recent-first. Returns an
 * empty list when the directory is missing or unreadable.
 */
export function listSessions(dir: string): SessionSummary[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const summaries: SessionSummary[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const summary = summarizeSessionFile(join(dir, name));
    if (summary !== undefined) summaries.push(summary);
  }
  return summaries.toSorted((a, b) => b.mtimeMs - a.mtimeMs);
}

/** The picker label for a session — date, first prompt, and message count. */
export function formatSessionLabel(summary: SessionSummary): string {
  const when = new Date(summary.mtimeMs).toISOString().slice(0, 16).replace("T", " ");
  const plural = summary.messageCount === 1 ? "" : "s";
  return `${when} · ${summary.title} · ${summary.messageCount} msg${plural}`;
}

/** Injectable seams so the command is drivable under the test harness. */
export interface SessionsDeps {
  /** Directory that holds this project's past session files. */
  resolveSessionsDir: (ctx: ExtensionContext) => string | undefined;
  /** Resume `path`; returns true when a switch actually happened. */
  resume: (ctx: ExtensionCommandContext, path: string) => Promise<boolean>;
}

/** Default: past sessions sit beside the current session file. */
function defaultResolveSessionsDir(ctx: ExtensionContext): string | undefined {
  const file = ctx.sessionManager.getSessionFile();
  return file === undefined ? undefined : dirname(file);
}

/**
 * Default resume via Pi's native session switch. Outside a command context
 * (e.g. the test harness) `switchSession` is absent — degrade to telling the
 * user how to resume by hand rather than throwing.
 */
async function defaultResume(ctx: ExtensionCommandContext, path: string): Promise<boolean> {
  if (typeof ctx.switchSession !== "function") {
    ctx.ui.notify(`history: resume manually with  pi --resume ${path}`, "info");
    return false;
  }
  // switchSession replaces the session and invalidates this ctx, so this await
  // is the LAST use of it — neither this function nor its caller touches ctx
  // afterwards. Post-replacement work would go in switchSession's withSession
  // callback, which receives the NEW ctx (none is needed here; core/stale.ts
  // documents the pattern).
  const result = await ctx.switchSession(path);
  return !result.cancelled;
}

const HISTORY_MAX_VISIBLE = 12;
/** One-line key hint shown under the board. */
export const HISTORY_HINT = "enter resume · esc close";

/** Board rows: one per session, value = path (the unique key back to the summary). */
export function buildHistoryRows(sessions: readonly SessionSummary[]): SelectItem[] {
  return sessions.map((summary) => ({ value: summary.path, label: formatSessionLabel(summary) }));
}

/**
 * The `/history` board: a `SelectList` of past sessions. Enter resolves the
 * highlighted row's path (→ resume); Esc resolves `undefined` (→ dismiss, no
 * resume) — Convention A (`boardOnEnterStandard`).
 *
 * `framed` (T-346, centered-overlay boards): the frame draws the key legend
 * on its own bottom rule, so the inner picker must not repeat `HISTORY_HINT`.
 * Anchored mounts leave it `false` and keep the inline hint.
 */
export function createHistoryPicker(
  rows: SelectItem[],
  listTheme: SelectListTheme,
  done: (path: string | undefined) => void,
  framed: boolean = false,
): Component {
  const list = new SelectList(rows, HISTORY_MAX_VISIBLE, listTheme);
  list.onSelect = (item): void => done(item.value);
  list.onCancel = (): void => done(undefined);
  return {
    render(width: number): string[] {
      const lines = framed ? [...list.render(width)] : [...list.render(width), HISTORY_HINT];
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/**
 * Register `/history`. `deps` overrides the disk/resume seams for testing;
 * production uses the defaults above.
 */
export function registerSessionsCommand(pi: ExtensionAPI, deps: Partial<SessionsDeps> = {}): void {
  const resolveSessionsDir = deps.resolveSessionsDir ?? defaultResolveSessionsDir;
  const resume = deps.resume ?? defaultResume;

  pi.registerCommand("history", {
    description: "Past sessions board: enter resume · esc close",
    handler: async (_args, ctx): Promise<void> => {
      if (!ctx.hasUI) {
        ctx.ui.notify("history: needs an interactive UI to browse", "warning");
        return;
      }
      const dir = resolveSessionsDir(ctx);
      if (dir === undefined) {
        ctx.ui.notify("history: could not locate the session directory", "warning");
        return;
      }
      const sessions = listSessions(dir);
      if (sessions.length === 0) {
        ctx.ui.notify("history: no past sessions found", "info");
        return;
      }
      const rows = buildHistoryRows(sessions);
      const path = await mountBoard<string | undefined>(
        ctx,
        (done) => createHistoryPicker(rows, getSelectListTheme(), done, true),
        { height: "centered", title: "history", legend: () => [HISTORY_HINT] },
      );
      if (path === undefined) return;
      await resume(ctx, path);
    },
  });
}

/**
 * Register `/exit` — an exact alias for the built-in `/quit`. `ctx.shutdown()`
 * is Pi's supported "gracefully shutdown and exit" action (available in every
 * context) and drives the identical teardown path as `/quit`.
 */
export function registerExitCommand(pi: ExtensionAPI): void {
  pi.registerCommand("exit", {
    description: "Exit pi (alias for /quit)",
    handler: (_args, ctx): Promise<void> => {
      ctx.shutdown();
      return Promise.resolve();
    },
  });
}

// ---------------------------------------------------------------------------
// Auto session naming — after the first turn, name a new unnamed session with a
// cheap out-of-band completion. Replaces Pi's unhideable native /name workflow.
// ---------------------------------------------------------------------------

/** System prompt for the namer — terse, so the call stays cheap. */
const NAME_SYSTEM_PROMPT =
  "You name coding-assistant sessions. Read the user's first request and reply " +
  "with ONLY a 3-6 word title for the session — no punctuation, no quotes, no " +
  "preamble, just the title.";

/** Longest name we set. Pi normalizes further, but pre-capping avoids its warning. */
const NAME_MAX = 60;
/** How much of the first user prompt to feed the namer. */
const PROMPT_MAX = 500;

/**
 * Pre-sanitize a model-proposed title: collapse whitespace/newlines, strip
 * wrapping quotes, and cap the length. Pi normalizes names internally too, but
 * clean input avoids its truncation warning path.
 */
export function sanitizeSessionName(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  const dequoted = collapsed
    .replace(/^["'`]+/, "")
    .replace(/["'`]+$/, "")
    .trim();
  return dequoted.length > NAME_MAX ? dequoted.slice(0, NAME_MAX).trim() : dequoted;
}

/** First user prompt from the session branch, single-lined and truncated. */
function firstUserText(entries: readonly unknown[]): string | undefined {
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "message") continue;
    const message = record["message"];
    if (typeof message !== "object" || message === null) continue;
    const inner = message as Record<string, unknown>;
    if (inner["role"] !== "user") continue;
    const text = contentText(inner["content"]).replace(/\s+/g, " ").trim();
    if (text !== "") return text.length > PROMPT_MAX ? text.slice(0, PROMPT_MAX) : text;
  }
  return undefined;
}

/** The registry surface the cheap-model probe needs (a subset of ModelRegistry). */
export interface CheapModelSource {
  getAvailable(): Model<Api>[];
  isUsingOAuth(model: Model<Api>): boolean;
}

/** Per-request price proxy: input + output rate. Cheapest wins. */
function modelPrice(model: Model<Api>): number {
  return model.cost.input + model.cost.output;
}

/** The cheapest model in the list, or undefined when the list is empty. */
function cheapest(models: readonly Model<Api>[]): Model<Api> | undefined {
  return models.length === 0
    ? undefined
    : models.toSorted((a, b) => modelPrice(a) - modelPrice(b))[0];
}

/**
 * Pick the cheapest reachable model to name a session, preferring
 * subscription-OAuth providers: (a) Anthropic Haiku on OAuth, then (b) the
 * smallest xAI Grok on OAuth, then (c) the cheapest OpenRouter model — its
 * presence in `getAvailable()` already implies OpenRouter auth is configured.
 * Returns undefined when nothing qualifies, so the caller silently skips.
 */
export function pickCheapModel(source: CheapModelSource): Model<Api> | undefined {
  const available = source.getAvailable();
  const haiku = cheapest(
    available.filter(
      (m) => m.provider === "anthropic" && /haiku/i.test(m.id) && source.isUsingOAuth(m),
    ),
  );
  if (haiku !== undefined) return haiku;
  const grok = cheapest(
    available.filter((m) => m.provider === "xai" && /grok/i.test(m.id) && source.isUsingOAuth(m)),
  );
  if (grok !== undefined) return grok;
  return cheapest(available.filter((m) => m.provider === "openrouter"));
}

/** Plain-text content of an assistant completion, joined across text blocks. */
function assistantText(message: AssistantMessage): string {
  return message.content
    .filter((block): block is { type: "text"; text: string } => block.type === "text")
    .map((block) => block.text)
    .join(" ");
}

/** The out-of-band completion seam — Pi's real `complete`, faked in tests. */
export type CompleteFn = (
  model: Model<Api>,
  context: Context,
  options: ProviderStreamOptions,
) => Promise<AssistantMessage>;

/** Injectable deps for auto-naming (only the completion call needs faking). */
export interface AutoNameDeps {
  complete: CompleteFn;
}

/**
 * Name the current session from its first user prompt, once. No-ops (never
 * throws) when the session is already named, has no prompt yet, or no cheap
 * model / auth is reachable. Auth + headers come from Pi's own resolver, so the
 * request keeps first-party identity (L6) — nothing is hand-rolled.
 *
 * Stale-ctx invariant: every `ctx` read happens before the first await (a
 * session replacement invalidates the captured ctx — see core/stale.ts); after
 * the completion resolves only `pi` is touched, guarded below so a replacement
 * that landed while the call was in flight makes this bail, not throw.
 */
export async function autoNameSession(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  runComplete: CompleteFn,
): Promise<void> {
  const existing = pi.getSessionName();
  if (existing !== undefined && existing.trim() !== "") return;

  const prompt = firstUserText(ctx.sessionManager.getBranch());
  if (prompt === undefined) return;

  const model = pickCheapModel(ctx.modelRegistry);
  if (model === undefined) return;

  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
  if (!auth.ok || auth.apiKey === undefined || auth.apiKey === "") return;

  const options: ProviderStreamOptions = { apiKey: auth.apiKey };
  if (auth.headers !== undefined) options.headers = auth.headers;
  if (auth.env !== undefined) options.env = auth.env;

  const userMessage: Message = {
    role: "user",
    content: [{ type: "text", text: prompt }],
    timestamp: Date.now(),
  };
  const response = await runComplete(
    model,
    { systemPrompt: NAME_SYSTEM_PROMPT, messages: [userMessage] },
    options,
  );
  const title = sanitizeSessionName(assistantText(response));
  if (title === "") return;

  // Re-check the name now that the completion has resolved: the user may have
  // named the session (e.g. native `/name`) while the model call was in flight.
  // Only set our title if it is still unnamed — never clobber a name they set
  // during that window. The session may also have been REPLACED in that window
  // (reload/switch): the captured `pi` then throws Pi's stale guard on any
  // call — bail silently, the title belongs to a session that no longer
  // exists. Any other failure still propagates.
  let current: string | undefined;
  try {
    current = pi.getSessionName();
  } catch (error) {
    if (isStaleContextError(error)) return;
    throw error;
  }
  if (current === undefined || current.trim() === "") pi.setSessionName(title);
}

/**
 * Wire auto-naming to `turn_end`. Fires at most once per session (closure flag —
 * one factory call per Pi session) and never blocks the turn: the async naming
 * work is dispatched fire-and-forget, with any failure swallowed.
 */
export function registerAutoName(pi: ExtensionAPI, deps: Partial<AutoNameDeps> = {}): void {
  const runComplete: CompleteFn = deps.complete ?? complete;
  let attempted = false;
  pi.on("turn_end", (_event, ctx): void => {
    if (attempted) return;
    attempted = true;
    void autoNameSession(pi, ctx, runComplete).catch(() => {
      // Best-effort: naming failures never surface or interrupt the session.
    });
  });
}

export default function (pi: ExtensionAPI): void {
  registerSessionsCommand(pi);
  registerExitCommand(pi);
  registerAutoName(pi);
}
