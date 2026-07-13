/**
 * jardopi-sessions — browse and resume past session transcripts (PLAN ext #25, J-α).
 *
 * `/sessions` lists this project's prior session files (most-recent first) and
 * resumes the chosen one via Pi's native session switch. `/history` is
 * intentionally dropped — scrolling up already surfaces old prompts.
 *
 * Read-only: past sessions are Pi's JSONL transcript files on disk. The
 * read-only `ctx.sessionManager` has no `list()`, and Pi does not re-export its
 * session-dir/parse helpers, so this extension enumerates and parses the files
 * itself with node:fs — defensively: unreadable/corrupt files are skipped, never
 * thrown. Nothing is written to disk; state stays Pi-native.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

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
    ctx.ui.notify(`sessions: resume manually with  pi --resume ${path}`, "info");
    return false;
  }
  const result = await ctx.switchSession(path);
  return !result.cancelled;
}

/** Show the picker and map the choice back to its session. */
async function pickSession(
  ctx: ExtensionContext,
  sessions: readonly SessionSummary[],
): Promise<SessionSummary | undefined> {
  const byLabel = new Map(
    sessions.map((summary) => [formatSessionLabel(summary), summary] as const),
  );
  const choice = await ctx.ui.select("Resume a past session", [...byLabel.keys()]);
  return choice === undefined ? undefined : byLabel.get(choice);
}

/**
 * Register `/sessions`. `deps` overrides the disk/resume seams for testing;
 * production uses the defaults above.
 */
export function registerSessionsCommand(pi: ExtensionAPI, deps: Partial<SessionsDeps> = {}): void {
  const resolveSessionsDir = deps.resolveSessionsDir ?? defaultResolveSessionsDir;
  const resume = deps.resume ?? defaultResume;

  pi.registerCommand("sessions", {
    description: "Browse and resume a past session transcript",
    handler: async (_args, ctx): Promise<void> => {
      if (!ctx.hasUI) {
        ctx.ui.notify("sessions: needs an interactive UI to browse", "warning");
        return;
      }
      const dir = resolveSessionsDir(ctx);
      if (dir === undefined) {
        ctx.ui.notify("sessions: could not locate the session directory", "warning");
        return;
      }
      const sessions = listSessions(dir);
      if (sessions.length === 0) {
        ctx.ui.notify("sessions: no past sessions found", "info");
        return;
      }
      const picked = await pickSession(ctx, sessions);
      if (picked === undefined) return;
      await resume(ctx, picked.path);
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerSessionsCommand(pi);
}
