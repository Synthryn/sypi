/**
 * sypi-scope — scope & blast-radius guard: three deterministic, zero-LLM
 * checks on ONE `tool_call` seam.
 *
 *   1. Read-before-edit (hard block): an Edit/Write/patch to an existing file
 *      not read this session is blocked; a brand-new file is exempt.
 *   2. Blast-radius preview + diff-size budget (gate): a batch tripping the
 *      file-count or line budget blocks ONCE with a preview; a deliberate
 *      repeat of the exact same batch is let through. Recovery carve-out: a
 *      whole-file `write` to a path already edited incrementally this session
 *      (dirty, unverified) skips the gate — that's the correct recovery path.
 *   3. Scope flag (soft nudge): an edit outside the declared scope — derived
 *      from the active goal + doing-tasks (`allowed.ts`) — is flagged, never blocked.
 *
 * The two blocks always fire; only the soft flag is rate-limited and honors
 * the night "don't-nag" window. All state is in-memory, per session.
 */
import { existsSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { type AllowedScope, inScope, readAllowedPaths } from "./allowed.ts";
import { blastFingerprint, computeBlast, overBudget, renderBlast, touchedPaths } from "./blast.ts";
import { type ScopeConfig, readScopeConfig } from "./config.ts";
import { isNight, RateLimiter } from "./nag.ts";

const SCOPE_FLAG_TYPE = "sypi.scope.flag";
const SCOPE_GATE_TYPE = "sypi.scope.gate";

/** Injection seams so the guard is driven deterministically in tests. */
export interface ScopeDeps {
  readConfig?: (cwd: string, projectTrusted?: boolean) => ScopeConfig;
  /** Declared allowed scope for the session (default reads goal entry + tasks). */
  allowedPaths?: (cwd: string, entries: readonly unknown[]) => AllowedScope;
  /** Does a path exist on disk? (read-before-edit exempts brand-new files.) */
  exists?: (absolutePath: string) => boolean;
  /** Current time in ms (rate limiter + night window). */
  now?: () => number;
  /** Emit the transcript record before an advisory override may proceed. */
  reportAdvisory?: (content: string) => void;
}

interface ToolCallEvent {
  toolName: string;
  input: Record<string, unknown>;
}

interface ScopeCtx {
  cwd: string;
  isProjectTrusted(): boolean;
  sessionManager: { getEntries: () => readonly unknown[] };
}

interface BlockResult {
  block: true;
  reason: string;
}

function absPath(file: string, cwd: string): string {
  return isAbsolute(file) ? file : join(cwd, file);
}

function pathArg(input: Record<string, unknown>): string | undefined {
  for (const key of ["path", "file", "filePath"]) {
    const value = input[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return undefined;
}

/** `["a.ts", "b.ts"]` → `a.ts, b.ts`; used in the block/flag messages. */
function list(items: readonly string[]): string {
  return items.join(", ");
}

function renderFingerprint(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(renderFingerprint).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).toSorted(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `{${entries.map(([key, member]) => `${JSON.stringify(key)}:${renderFingerprint(member)}`).join(",")}}`;
}

/** Stable identity for a retry: same tool and complete call payload. */
function callFingerprint(toolName: string, input: Record<string, unknown>): string {
  return `${toolName}\u0000${renderFingerprint(input)}`;
}

export function registerScope(pi: ExtensionAPI, deps: ScopeDeps = {}): void {
  const readConfig = deps.readConfig ?? readScopeConfig;
  const allowedPaths = deps.allowedPaths ?? readAllowedPaths;
  const exists = deps.exists ?? existsSync;
  const now = deps.now ?? ((): number => Date.now());
  const reportAdvisory =
    deps.reportAdvisory ??
    ((content: string): void => {
      pi.sendMessage({
        customType: SCOPE_GATE_TYPE,
        content,
        display: true,
        details: undefined,
      });
    });

  // The read-before-edit known set: opened with `read`, or already-allowed edits.
  const known = new Set<string>();
  // Files read IN FULL this session (no offset/limit) — a blast-radius block on
  // one of these leads with repeat-to-proceed instead of smaller-edits.
  const fullyRead = new Set<string>();
  // Exact oversized calls already previewed — a repeat is advisory, not silent.
  const acknowledged = new Map<string, string>();
  // Recovery carve-out: files left dirty by an incremental edit this session;
  // a whole-file write to one of these is not gated.
  const dirty = new Set<string>();
  let limiterWindow = readConfig("").rateLimitMs;
  let limiter = new RateLimiter(limiterWindow);
  const limiterFor = (windowMs: number): RateLimiter => {
    if (windowMs !== limiterWindow) {
      limiter = new RateLimiter(windowMs);
      limiterWindow = windowMs;
    }
    return limiter;
  };

  /** Emit the soft scope flag (advisory, never triggers a turn). */
  const flagScope = (outOfScope: readonly string[], allowed: ReadonlySet<string>): void => {
    const declared = [...allowed].slice(0, 8).join(", ");
    const subject = outOfScope.length === 1 ? "is" : "are";
    pi.sendMessage({
      customType: SCOPE_FLAG_TYPE,
      content:
        `scope guard: ${list(outOfScope)} ${subject} outside the declared task scope ` +
        `(${declared}). If that is intended, carry on; otherwise this looks like scope ` +
        `creep — keep the change surgical and confined to the task's files.`,
      display: true,
      details: undefined,
    });
  };

  pi.on("tool_call", async (event, ctx) => {
    const { toolName, input } = event as unknown as ToolCallEvent;
    const cwd = (ctx as unknown as ScopeCtx).cwd;

    // Track reads — the source of the read-before-edit known set.
    if (toolName === "read") {
      const p = pathArg(input);
      if (p !== undefined) {
        const a = absPath(p, cwd);
        known.add(a);
        // A ranged read (offset and/or limit) is partial, not "fully read".
        if (input["offset"] === undefined && input["limit"] === undefined) fullyRead.add(a);
      }
      return undefined;
    }

    const touched = touchedPaths(toolName, input);
    if (touched.length === 0) return undefined; // not a tracked mutation
    const config = readConfig(cwd, (ctx as unknown as ScopeCtx).isProjectTrusted());
    const abs = touched.map((p) => absPath(p, cwd));

    // 1. Read-before-edit (hard block). Only files that already exist count — a
    //    brand-new file cannot have been read first.
    if (config.readBeforeEdit) {
      const unread = abs.filter((a) => exists(a) && !known.has(a));
      if (unread.length > 0) {
        const rels = unread.map((a) => relative(cwd, a) || a);
        const verb = rels.length === 1 ? "was" : "were";
        const noun = rels.length === 1 ? "it" : "them";
        return {
          block: true,
          reason:
            `read-before-edit: ${list(rels)} ${verb} not read this session. An agent should ` +
            `not edit a file it has not read — open ${noun} with the read tool first, then edit.`,
        } satisfies BlockResult;
      }
    }

    // 2. Blast-radius preview + diff-size budget (gate once per batch).
    if (config.blastRadius) {
      const blast = computeBlast(toolName, input, cwd, cwd);
      const isRecovery = toolName === "write" && abs.every((a) => dirty.has(a));
      if (overBudget(blast, config.maxFiles, config.maxLines) && !isRecovery) {
        const fingerprint = `${blastFingerprint(blast)}\u0000${callFingerprint(toolName, input)}`;
        const priorReason = acknowledged.get(fingerprint);
        if (priorReason === undefined) {
          // Every touched file already fully read this session (a brand-new
          // file never qualifies) leads with repeat-to-proceed instead of
          // "break it up" — the agent has what it needs to resend as-is.
          const wasFullyRead = abs.every((a) => exists(a) && fullyRead.has(a));
          const reason = wasFullyRead
            ? `scope gate: this batch is large — ${renderBlast(blast)}. Every file here was ` +
              `already read in full this session — re-send the identical write to proceed ` +
              `deliberately, or break it into smaller, verifiable edits (the surgical-changes ` +
              `rule) if you'd rather. Recovery carve-out: a whole-file write to a path you ` +
              `already edited this session passes automatically, no repeat needed.`
            : `scope gate: this batch is large — ${renderBlast(blast)}. Break it into smaller, ` +
              `verifiable edits (the surgical-changes rule), or repeat this exact change to ` +
              `proceed deliberately. Recovery carve-out: a whole-file write to a path you ` +
              `already edited this session passes automatically, no repeat needed.`;
          acknowledged.set(fingerprint, reason);
          return { block: true, reason } satisfies BlockResult;
        }
        try {
          reportAdvisory(
            `scope gate: advisory override after one identical rejection — proceeding deliberately. ${priorReason}`,
          );
        } catch {
          return {
            block: true,
            reason:
              "scope gate: advisory override was not recorded. Retry this exact change after the transcript is available.",
          } satisfies BlockResult;
        }
      }
    }

    // Gates passed — mark the touched files known so a follow-up edit to the
    // same file is not re-blocked by read-before-edit.
    for (const a of abs) known.add(a);

    // An incremental edit leaves a file dirty until a whole-file write clears it.
    if (toolName === "write") {
      for (const a of abs) dirty.delete(a);
    } else if (toolName === "edit" || toolName === "ast_edit" || toolName === "apply_patch") {
      for (const a of abs) dirty.add(a);
    }

    // 3. Scope flag (soft, rate-limited, night-gated). Never blocks.
    if (config.scopeGuard) {
      const { root, allowed } = allowedPaths(
        cwd,
        (ctx as unknown as ScopeCtx).sessionManager.getEntries(),
      );
      if (allowed.size > 0) {
        const outOfScope = abs
          .map((a) => relative(root, a) || a)
          .filter((rel) => !inScope(rel, allowed));
        if (outOfScope.length > 0 && !isNight(new Date(now()), config.night)) {
          const rate = limiterFor(config.rateLimitMs);
          const fresh = outOfScope.filter((rel) => rate.allow(`scope:${rel}`, now()));
          if (fresh.length > 0) flagScope(fresh, allowed);
        }
      }
    }
    return undefined;
  });
}

export default function (pi: ExtensionAPI): void {
  registerScope(pi);
}
