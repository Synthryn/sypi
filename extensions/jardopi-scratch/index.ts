/**
 * jardopi-scratch — a per-session throwaway workspace (L2/L3).
 *
 * Pi has no built-in scratchpad. This gives the agent one
 * directory, OUTSIDE any repo, for intermediate/scratch files:
 * `~/.pi/agent/jardopi/scratch/<session>/` (via core `scratchDir`). A single
 * `scratch` tool (op: path|write|read|list|clear, L2) resolves every op strictly
 * under that dir — escapes are rejected. The path is also surfaced to the agent
 * through THIS extension's own `context` hook (once per session) so plain
 * Read/Write/Bash work there too. Lifecycle: `session_shutdown` wipes this
 * session's dir (unless kept); `session_start` sweeps dirs older than the TTL (via
 * core `sweepScratch`) so crashed sessions leave nothing behind. TTL config:
 * profile `scratch.ttlDays` or env JARDOPI_SCRATCH_TTL_DAYS (default 7; env wins
 * as a one-off override). JARDOPI_SCRATCH_KEEP=1/true keeps the dir on exit.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  activeProfile,
  genericToolCard,
  profilePath,
  scratchDir,
  strArg,
  sweepScratch,
  toolCardRenderers,
} from "../../core/index.ts";

const DEFAULT_TTL_DAYS = 7;

/** Positive, finite TTL override from env JARDOPI_SCRATCH_TTL_DAYS, else undefined. */
function envTtlDays(): number | undefined {
  const raw = process.env["JARDOPI_SCRATCH_TTL_DAYS"];
  if (raw === undefined || raw === "") return undefined;
  const days = Number(raw);
  return Number.isFinite(days) && days > 0 ? days : undefined;
}

/** Just the `scratch.ttlDays` slice of a profile; every other profile key is ignored. */
const SCRATCH_PROFILE_SCHEMA = Type.Object({
  scratch: Type.Optional(Type.Object({ ttlDays: Type.Optional(Type.Number()) })),
});

/** Positive, finite TTL from the active profile's `scratch.ttlDays`, else undefined. */
function profileTtlDays(cwd: string): number | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(profilePath(activeProfile(cwd)), "utf8"));
    if (Check(SCRATCH_PROFILE_SCHEMA, raw)) {
      const days = raw.scratch?.ttlDays;
      if (days !== undefined && Number.isFinite(days) && days > 0) return days;
    }
  } catch {
    // no/unreadable/invalid profile file — fall back to the default
  }
  return undefined;
}

/**
 * Resolve the stale-dir TTL in days. Precedence: env JARDOPI_SCRATCH_TTL_DAYS (a
 * one-off override) → active profile `scratch.ttlDays` → 7.
 */
export function ttlDays(cwd: string = process.cwd()): number {
  return envTtlDays() ?? profileTtlDays(cwd) ?? DEFAULT_TTL_DAYS;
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
    ...toolCardRenderers("scratch", genericToolCard({ target: (a) => strArg(a, "op") ?? "" })),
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
    sweepScratch(ttlDays(), { exclude: current });
    return undefined;
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    if (keepOnExit()) return undefined;
    rmSync(scratchDir(sessionKey(ctx)), { recursive: true, force: true });
    return undefined;
  });
}
