/**
 * jardopi-scope — scope & blast-radius guard.
 *
 * Enforces the surgical-changes law mechanically with three deterministic,
 * zero-LLM checks wired onto ONE `tool_call` seam (L2: no model-facing tool):
 *
 *   1. Read-before-edit (hard block): an Edit/Write/patch to an existing file
 *      that was NOT read this session is blocked — "an agent should not edit
 *      something without reading it first." Files opened with the `read` tool
 *      (and files just written) are the known set; a brand-new file (no file on
 *      disk yet) is exempt, since it cannot be read first.
 *   2. Blast-radius preview + diff-size budget (gate): before a batch that trips
 *      the file-count or estimated-line budget, block ONCE with a preview
 *      ("N files, ~M lines, touches auth/db") — a deliberate repeat of the exact
 *      same batch is then let through (acknowledge-then-proceed). Recovery
 *      carve-out: a whole-file `write` to a path this session already edited
 *      incrementally (dirty, unverified since) passes without the repeat
 *      ritual — the correct recovery for a botched incremental-edit sequence is
 *      a fresh whole-file write, not another patch a weak model may not know to
 *      repeat deliberately.
 *   3. Scope flag (soft nudge): an edit landing outside the declared scope —
 *      derived from the active goal entry and doing-tasks WITHOUT importing
 *      jardopi-goal/jardopi-tasks (allowed.ts reads their entry/file shapes) — is
 *      flagged, never blocked.
 *
 * The two blocks guard correctness and always fire; only the soft flag is
 * rate-limited and honors the night "don't-nag" window. L1: imports only
 * jardopi-core (none needed — deps are node + local). L3: all state is in-memory,
 * per session; nothing is written to the repo.
 */
import { existsSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type AllowedScope, inScope, readAllowedPaths } from "./allowed.ts";
import { blastFingerprint, computeBlast, overBudget, renderBlast, touchedPaths } from "./blast.ts";
import { type ScopeConfig, readScopeConfig } from "./config.ts";
import { isNight, RateLimiter } from "./nag.ts";

const SCOPE_FLAG_TYPE = "jardopi.scope.flag";

/** Injection seams so the guard is driven deterministically in tests. */
export interface ScopeDeps {
  readConfig?: (cwd: string) => ScopeConfig;
  /** Declared allowed scope for the session (default reads goal entry + tasks). */
  allowedPaths?: (cwd: string, entries: readonly unknown[]) => AllowedScope;
  /** Does a path exist on disk? (read-before-edit exempts brand-new files.) */
  exists?: (absolutePath: string) => boolean;
  /** Current time in ms (rate limiter + night window). */
  now?: () => number;
}

interface ToolCallEvent {
  toolName: string;
  input: Record<string, unknown>;
}

interface ScopeCtx {
  cwd: string;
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

export function registerScope(pi: ExtensionAPI, deps: ScopeDeps = {}): void {
  const readConfig = deps.readConfig ?? readScopeConfig;
  const allowedPaths = deps.allowedPaths ?? readAllowedPaths;
  const exists = deps.exists ?? existsSync;
  const now = deps.now ?? ((): number => Date.now());

  // Files known this session: opened with `read`, or written/edited by an
  // already-allowed call. The read-before-edit set.
  const known = new Set<string>();
  // Files read IN FULL this session (no offset/limit range on the read call).
  // T-405: a blast-radius block on a target the agent already fully read
  // should lead with repeat-to-proceed, not smaller-edits, since the model
  // has everything it needs to safely resend the identical write.
  const fullyRead = new Set<string>();
  // Blast fingerprints already previewed — a repeat is let through.
  const acknowledged = new Set<string>();
  // Files this session's own incremental edits left dirty (unverified since) —
  // the recovery carve-out: a whole-file write to one of these is not gated.
  const dirty = new Set<string>();
  // Rate limiter for the soft scope flag; rebuilt if the window is reconfigured.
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
    const config = readConfig(cwd);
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

    // 2. Blast-radius preview + diff-size budget (gate once per batch), with a
    //    recovery carve-out: a whole-file `write` to a path this session already
    //    edited incrementally (dirty, unverified) skips the gate entirely.
    if (config.blastRadius) {
      const blast = computeBlast(toolName, input, cwd, cwd);
      const isRecovery = toolName === "write" && abs.every((a) => dirty.has(a));
      if (overBudget(blast, config.maxFiles, config.maxLines) && !isRecovery) {
        const fingerprint = blastFingerprint(blast);
        if (!acknowledged.has(fingerprint)) {
          acknowledged.add(fingerprint);
          // T-405: if every touched file exists AND was already fully read
          // this session, the agent has what it needs to safely resend the
          // identical write — lead with that instead of "break it up",
          // which was steering models into the expensive hashline edit
          // spiral the gate exists to prevent. A brand-new file was never
          // read (nothing to read), so it does not qualify.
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
          return { block: true, reason } satisfies BlockResult;
        }
      }
    }

    // Gates passed — the edit is going through. Mark the touched files known so a
    // follow-up edit to the same file is not re-blocked by read-before-edit.
    for (const a of abs) known.add(a);

    // Track the recovery carve-out: an incremental edit leaves a file dirty
    // (unverified) until a whole-file write re-establishes a known-good state,
    // which then clears it.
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
