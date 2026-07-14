/**
 * jardopi-scratch — a per-session throwaway workspace (PLAN ext, L2/L3).
 *
 * Pi has no equivalent of Claude Code's scratchpad. This gives the agent one
 * directory, OUTSIDE any repo, for intermediate/scratch files:
 * `~/.pi/agent/jardopi/scratch/<session>/` (via core `scratchDir`). A single
 * `scratch` tool (op: path|write|read|list|clear, L2) resolves every op strictly
 * under that dir — escapes are rejected. The path is also surfaced to the agent
 * through THIS extension's own `context` hook (once per session) so plain
 * Read/Write/Bash work there too. Lifecycle: `session_shutdown` wipes this
 * session's dir (unless kept); `session_start` sweeps dirs older than the TTL so
 * crashed sessions leave nothing behind. Config via env: JARDOPI_SCRATCH_TTL_DAYS
 * (default 7) and JARDOPI_SCRATCH_KEEP (1/true keeps the dir on exit).
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { scratchDir, scratchRoot } from "../../core/index.ts";

const DEFAULT_TTL_DAYS = 7;
const DAY_MS = 86_400_000;

/** Configured stale-dir TTL in ms (env JARDOPI_SCRATCH_TTL_DAYS, default 7d). */
export function ttlMs(): number {
  const raw = process.env["JARDOPI_SCRATCH_TTL_DAYS"];
  const days = raw === undefined || raw === "" ? DEFAULT_TTL_DAYS : Number(raw);
  if (!Number.isFinite(days) || days <= 0) return DEFAULT_TTL_DAYS * DAY_MS;
  return days * DAY_MS;
}

/** True when the session dir should survive shutdown (env JARDOPI_SCRATCH_KEEP). */
export function keepOnExit(): boolean {
  const raw = process.env["JARDOPI_SCRATCH_KEEP"];
  return raw === "1" || raw === "true";
}

/** A stable key for the active session; falls back gracefully under test fakes. */
export function sessionKey(ctx: ExtensionContext): string {
  const mgr = ctx.sessionManager as {
    getSessionId?: () => string;
    getSessionFile?: () => string | undefined;
  };
  if (typeof mgr.getSessionId === "function") {
    const id = mgr.getSessionId();
    if (typeof id === "string" && id !== "") return id;
  }
  const file = typeof mgr.getSessionFile === "function" ? mgr.getSessionFile() : undefined;
  if (typeof file === "string" && file !== "") return basename(file).replace(/\.jsonl$/, "");
  return "default";
}

/**
 * Resolve `name` strictly inside `baseDir`. Returns the absolute path, or
 * undefined when `name` is absolute, empty, or escapes the dir (`..`).
 */
export function resolveInDir(baseDir: string, name: string): string | undefined {
  const target = resolve(baseDir, name);
  const rel = relative(baseDir, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return undefined;
  }
  return target;
}

/**
 * Remove session scratch dirs whose mtime is older than `ttl`. `exclude` is the
 * on-disk name of the active session's dir, never swept. Returns removed names.
 * Missing root / unreadable entries are skipped, never thrown (crash-safe).
 */
export function sweepStale(ttl: number, now: number, exclude?: string): string[] {
  const root = scratchRoot();
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    if (name === exclude) continue;
    const full = join(root, name);
    try {
      const stat = statSync(full);
      if (!stat.isDirectory()) continue;
      if (now - stat.mtimeMs > ttl) {
        rmSync(full, { recursive: true, force: true });
        removed.push(name);
      }
    } catch {
      // unreadable / vanished entry — skip it, keep sweeping the rest
    }
  }
  return removed;
}

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("path"),
      Type.Literal("write"),
      Type.Literal("read"),
      Type.Literal("list"),
      Type.Literal("clear"),
    ],
    {
      description:
        "path: return/create the session scratch dir · write: name+content · " +
        "read: name · list: names in the dir · clear: wipe the dir",
    },
  ),
  name: Type.Optional(
    Type.String({
      description: "file name relative to the scratch dir (write/read); subdirs allowed",
    }),
  ),
  content: Type.Optional(Type.String({ description: "file content (write)" })),
});

interface ToolText {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError?: boolean;
}

function ok(text: string): ToolText {
  return { content: [{ type: "text", text }], details: undefined };
}

function fail(text: string): ToolText {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

/** Human-readable listing of the session dir's top-level entries. */
function listDir(dir: string): string {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    if (entries.length === 0) return "(empty)";
    return entries
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
      .toSorted((a, b) => a.localeCompare(b))
      .join("\n");
  } catch {
    return "(empty)";
  }
}

function runOp(dir: string, params: { op: string; name?: string; content?: string }): ToolText {
  switch (params.op) {
    case "path":
      return ok(dir);
    case "list":
      return ok(listDir(dir));
    case "clear": {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      return ok(`cleared ${dir}`);
    }
    case "write": {
      if (params.name === undefined || params.name === "") return fail("op:write requires name");
      if (params.content === undefined) return fail("op:write requires content");
      const target = resolveInDir(dir, params.name);
      if (target === undefined)
        return fail(`refused: name escapes the scratch dir: ${params.name}`);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, params.content);
      return ok(`wrote ${target} (${params.content.length} bytes)`);
    }
    case "read": {
      if (params.name === undefined || params.name === "") return fail("op:read requires name");
      const target = resolveInDir(dir, params.name);
      if (target === undefined)
        return fail(`refused: name escapes the scratch dir: ${params.name}`);
      try {
        return ok(readFileSync(target, "utf8"));
      } catch {
        return fail(`not found: ${params.name}`);
      }
    }
    default:
      return fail(`unknown op: ${params.op}`);
  }
}

const CONTEXT_MARKER = "<scratch-workspace";

/** Does a message already carry the injected scratch block? content is string | parts. */
function containsMarker(content: unknown): boolean {
  if (typeof content === "string") return content.includes(CONTEXT_MARKER);
  if (Array.isArray(content)) {
    return content.some(
      (part) =>
        typeof part === "object" &&
        part !== null &&
        "text" in part &&
        typeof (part as { text: unknown }).text === "string" &&
        (part as { text: string }).text.includes(CONTEXT_MARKER),
    );
  }
  return false;
}

/** The one-time user message that tells the agent where its scratch dir is. */
export function scratchContextMessage(dir: string): string {
  return (
    `<scratch-workspace path="${dir}">\n` +
    "Throwaway workspace outside any repo for intermediate/scratch files. " +
    "Read/Write/Bash freely here, or use the `scratch` tool " +
    "(op: path|write|read|list|clear). Wiped when this session ends.\n" +
    "</scratch-workspace>"
  );
}

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    name: "scratch",
    label: "Scratch",
    description:
      "Per-session throwaway workspace outside any repo. op:path returns/creates the dir, " +
      "op:write (name+content) and op:read (name) resolve strictly inside it (escapes rejected), " +
      "op:list shows its entries, op:clear wipes it.",
    parameters,
    execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const dir = scratchDir(sessionKey(ctx));
      return Promise.resolve(runOp(dir, params));
    },
  });

  pi.on("context", async (event, ctx) => {
    const already = event.messages.some(
      (message) => "content" in message && containsMarker(message.content),
    );
    if (already) return undefined;
    const dir = scratchDir(sessionKey(ctx));
    return {
      messages: [
        {
          role: "user",
          content: scratchContextMessage(dir),
          timestamp: Date.now(),
        },
        ...event.messages,
      ],
    };
  });

  pi.on("session_start", async (_event, ctx) => {
    const current = basename(scratchDir(sessionKey(ctx)));
    sweepStale(ttlMs(), Date.now(), current);
    return undefined;
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    if (keepOnExit()) return undefined;
    rmSync(scratchDir(sessionKey(ctx)), { recursive: true, force: true });
    return undefined;
  });
}
