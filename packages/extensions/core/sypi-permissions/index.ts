/**
 * sypi-permissions — the approval policy source and its user surface.
 *
 * This extension no longer holds the gate. It registers a decider with the
 * host's tool-call authority (core/authority), which the agent loop consults
 * after the whole `tool_call` chain has run, on the arguments that will
 * execute. The authority owns enforcement — gate classes, retry stability, the
 * subagent ceiling, the audit record — and this module owns what the answer
 * should be and how it is asked.
 *
 * The policy: consult the active profile's ruleset via core/perm-client —
 * allow → pass, deny → reject, ask → interactive prompt (allow once / deny once
 * / always-allow / always-deny, persisted per profile). Bash commands are
 * inspected *semantically* (guard.ts): chains are split, wrappers unwrapped, and
 * destructive intents flagged, so `bash -c "…"` or `cd x && rm -rf /` cannot
 * slip past a glob. Explicit rules are hard (deny never prompts, allow allows);
 * guard hits escalate the ask prompt. Non-interactive contexts fail closed.
 * Secret files are not rejected here — sypi-redact masks them.
 *
 * The interactive ruleset editor and the `/permissions` command were retired:
 * the approval policy now lives under /settings → Permissions (ruleset edit,
 * add rule, default project trust).
 *
 * What this cannot see, wherever it lives: extension code, which runs in this
 * process at the user's uid, and MCP server processes. Its answers are about
 * the model.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AuthorityRequest, AuthorityVerdict, ExtensionAPI } from "@synthryn/sypi-coding-agent";
import {
  authorityBypassed,
  canonicalCommandText,
  clearAuthorityLedger,
  corePermissionQuarantineState,
  evaluate,
  hasCorePermissionAuthorityService,
  highRiskEgress,
  isFileReadTool,
  isPermissionSecretFile,
  loadLearnedDenies,
  normalize,
  permissionPathMatchesAutoApprove as pathMatchesAutoApprove,
  permissionPathWithinCwd as pathWithinCwd,
  recordDenial,
  registerCompatibilityAuthorityDecider,
  runGuard,
  SessionQuarantine,
  setSessionPosture,
  type GuardHit,
  type PermissionDecision,
  type PermissionQuery,
  type PermissionRule,
  type SimpleCommand,
  PermissionState,
} from "@synthryn/sypi-coding-agent";
import { guardConfigPath, loadGuardConfig } from "./guard.ts";
import { createReplyChannel, type ReplyChannel } from "./channel.ts";
import { readApprovalConfig, type ApprovalConfig } from "./config.ts";

/**
 * How long a subagent child waits on an escalated ask before failing closed
 * (deny). Short enough to not strand the child's tool loop, long enough for the
 * owner to answer a live prompt — a couple of minutes.
 */
const PERM_TIMEOUT_MS = 120_000;
const permissionState = new PermissionState();

/** Read-only tools whose zero-guard-hit ask stays cheap (auto-allow, no owner
 *  round-trip) even with a live channel — matches the read collapse. */
const READONLY_TOOLS = new Set(["read", "grep", "find", "ls", "glob", "web"]);

function isReadOnlyTool(tool: string): boolean {
  return READONLY_TOOLS.has(tool);
}

/**
 * `undefined` in a normal session, plain headless `sypi -p`, or a subagent with
 * no reply dir: with no channel and no UI, an ask fails closed (deny).
 */
function autoChannel(): ReplyChannel | undefined {
  if (process.env["SYPI_SUBAGENT_CHANNEL"] !== "1") return undefined;
  const replyDir = process.env["SYPI_SUBAGENT_REPLY_DIR"];
  if (replyDir === undefined || replyDir === "") return undefined;
  return createReplyChannel({
    replyDir,
    write: (line) => {
      process.stdout.write(line);
    },
    timeoutMs: PERM_TIMEOUT_MS,
  });
}

export interface PermissionsOptions {
  /** Override the reply channel (tests). Production auto-detects it from the
   *  subagent channel marker + reply dir. */
  channel?: ReplyChannel;
}

/** Extract a permission query from a tool-call event. */
export function queryFromToolCall(
  toolName: string,
  input: Record<string, unknown>,
): PermissionQuery {
  const query: PermissionQuery = { tool: toolName };
  const command = input["command"];
  if (typeof command === "string") query.command = command;
  const path = input["path"] ?? input["file"] ?? input["filePath"];
  if (typeof path === "string") query.path = path;
  return query;
}

function activeRuleset(cwd: string, projectTrusted = false): string {
  return permissionState.activeRuleset(cwd, projectTrusted);
}

/** Append an "always" decision to the active ruleset (persists across sessions). */
export function persistRule(ruleset: string, rule: PermissionRule): void {
  permissionState.append(ruleset, rule);
}

export interface CommandDecision {
  decision: PermissionDecision;
  /** The normalized command segment that hit a deny rule, when one did. */
  denied?: string;
}

/**
 * Any deny hit, raw or per segment, is a hard deny; a chained command is
 * only allowed when every segment matches an allow rule.
 */
export function decideCommand(
  rules: readonly PermissionRule[],
  query: PermissionQuery,
  commands: readonly SimpleCommand[],
): CommandDecision {
  const raw = evaluate(rules, query);
  const segments = commands.filter((c) => c.argv.length > 0);
  // Match on the canonical text (git global flags stripped) so a `git -c …`/
  // `git -C …` prefix cannot slip a git verb past a deny glob.
  const decisions = segments.map((c) =>
    evaluate(rules, { tool: query.tool, command: canonicalCommandText(c) }),
  );
  if (raw === "deny") return { decision: "deny" };
  const deniedAt = decisions.indexOf("deny");
  if (deniedAt !== -1) {
    const hit = segments[deniedAt];
    return hit === undefined ? { decision: "deny" } : { decision: "deny", denied: hit.text };
  }
  if (segments.length <= 1) {
    if (raw === "allow" || decisions[0] === "allow") return { decision: "allow" };
    return { decision: "ask" };
  }
  if (decisions.every((d) => d === "allow")) return { decision: "allow" };
  return { decision: "ask" };
}

// ---------------------------------------------------------------------------
// Untrusted-content quarantine — prompt-injection / lethal-trifecta defense.
// Once a session ingests content nobody vouched for, high-risk EGRESS is gated
// until the human re-arms; reads, edits and recognized local commands stay
// untouched. A targeted exfil floor, not a session lockdown.
//
// Two things arm it: a `web`/MCP result, and the first read of a file in a
// project the user has not trusted. The second is the common case — a poisoned
// README, source comment, test fixture or vendored dependency is how a coding
// agent actually gets instructions from an attacker, and it does not involve
// the network at all.
//
// WHAT THIS DOES NOT CLOSE, stated in one place so the gaps are countable
// rather than discovered:
//
//  1. A further `web` fetch is not gated post-taint. The `web` tool is a taint
//     source itself, and gating it wholesale breaks ordinary multi-page
//     research (read A → read B → …), so a fetch whose URL smuggles data in its
//     query string is out of scope. Closing it needs per-URL data analysis.
//  2. A read inside a TRUSTED project does not taint. Trust is the user's
//     statement that they vouch for the contents; honoring it is the point of
//     asking. A dependency vendored into a trusted repo is therefore inside the
//     boundary, and nothing here notices when it changes.
//  3. Interpreters and package managers on the local allowlist stay runnable
//     post-taint in their ordinary form — `node app.js`, `npm test`, `make`.
//     Each of them runs project-controlled code that can open a socket. This is
//     the same posture the autopilot allowlist takes deliberately (see the
//     comment on SAFE_LOCAL_COMMANDS); gating them would stop a tainted session
//     doing any work at all. Only the inline-eval form is gated.
//  4. Egress through a file the model wrote and then ran under an allowlisted
//     interpreter is item 3 with an extra step. Static command analysis cannot
//     see it, and no amount of denylist entries changes that.
//
// Everything else fails CLOSED: an unrecognized binary is treated as egress
// rather than assumed local, which is the same argument SAFE_LOCAL_COMMANDS
// makes one door over and the reason this stopped being a denylist.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Approval ergonomics — posture presets + autoApprove globs. These only
// ever fast-path the SAFE, ordinarily-approved majority; every dangerous channel
// (the catastrophic floor, the quarantine, learned denies) sits ABOVE
// them and is unchanged. Auto-approve can never wave a floor op through.
// ---------------------------------------------------------------------------

/**
 * Shared by the `allow` branch and the approval fast-path so both enforce
 * the identical floor and can never drift.
 *
 * Only `floor`-severity hits reach here. A `warn` hit means the guard could not
 * vouch for the command, which escalates the prompt and defeats every fast path
 * but is not grounds for overruling a ruleset that says allow.
 */
function catastrophicFloorReason(commands: readonly SimpleCommand[]): string | undefined {
  const hits = runGuard(commands, {}).filter((hit) => hit.severity === "floor");
  if (hits.length === 0) return undefined;
  return `blocked by sypi safety floor: ${hits.map((h) => h.reason).join("; ")}`;
}

/** Tools whose in-cwd writes the approval fast-path may collapse. NEVER bash,
 *  NEVER egress, NEVER a read (reads already collapse on their own). */
const AUTO_APPROVE_TOOLS = new Set(["edit", "write"]);

/**
 * ALLOWLIST of shell binaries autopilot may fast-path — known-safe read/build/
 * local commands. Deliberately an allowlist, not a denylist: a denylist of
 * "egress binaries" leaks (httpie `http`/`https`, `aws`/`gcloud`/`az`, `gh api`,
 * `mail`/`sendmail`, DNS tools `dig`/`host`/`nslookup`, `socat`, novel tools…),
 * and any miss silently exfiltrates. With an allowlist, every UNRECOGNIZED
 * binary — every egress tool known or novel — falls through to a prompt
 * (fail-closed). Egress binaries are simply absent here; that is the point.
 */
const SAFE_LOCAL_COMMANDS: ReadonlySet<string> = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "find",
  "pwd",
  "echo",
  "which",
  "file",
  "stat",
  "tree",
  "cd",
  "mkdir",
  "cp",
  "mv",
  "touch",
  "node",
  "python",
  "python3",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "make",
  "just",
  "cargo",
  "go",
  "tsc",
  "vitest",
  "jest",
  "sed",
  "awk",
  "jq",
  "sort",
  "uniq",
  "cut",
]);

/** Git subcommands autopilot may fast-path — read/local verbs only. NEVER `push`
 *  or any remote/network verb (those, and unknown verbs, fall through to prompt). */
const GIT_SAFE_VERBS: ReadonlySet<string> = new Set([
  "status",
  "diff",
  "log",
  "show",
  "add",
  "commit",
  "stash",
  "branch",
  "checkout",
]);

function commandBase(word: string | undefined): string {
  return word === undefined ? "" : word.slice(word.lastIndexOf("/") + 1);
}

/**
 * Fail-closed: a chain is safe only when EVERY segment's binary is on the
 * allowlist; a runtime-produced or unrecognized binary makes the whole line
 * unsafe (a prompt).
 */
function isSafeLocalCommand(commands: readonly SimpleCommand[]): boolean {
  const segments = commands.filter((cmd) => cmd.argv.length > 0);
  if (segments.length === 0) return false;
  return segments.every((cmd) => {
    if (cmd.dynamicCommand) return false; // binary produced at runtime → unknown
    const name = commandBase(cmd.argv[0]);
    if (name === "git") {
      // canonicalCommandText strips git's global flags → "git <verb> …".
      const verb = canonicalCommandText(cmd).split(" ")[1];
      return verb !== undefined && GIT_SAFE_VERBS.has(verb);
    }
    return SAFE_LOCAL_COMMANDS.has(name);
  });
}

/**
 * NEVER consulted for a guard-flagged ask, and the caller still runs the
 * catastrophic floor before honoring a `true`, so this can only widen
 * approval of the harmless majority, never lower the floor.
 */
function autoApproveAsk(
  cfg: ApprovalConfig,
  query: PermissionQuery,
  commands: readonly SimpleCommand[],
  cwd: string,
): boolean {
  if (query.path !== undefined && AUTO_APPROVE_TOOLS.has(query.tool)) {
    if (!pathWithinCwd(query.path, cwd)) return false; // never outside the working tree
    if (cfg.posture !== "suggest") return true; // copilot/autopilot: any in-cwd edit
    return pathMatchesAutoApprove(cfg.autoApprove, query.path, cwd); // suggest: declared globs only
  }
  if (query.command !== undefined && cfg.posture === "autopilot") {
    // Autopilot fast-paths local commands via a fail-closed ALLOWLIST — every
    // egress tool (known or novel) is absent from it and therefore prompts. The
    // extra highRiskEgress veto closes the one overlap: `node`/`python` are on
    // the allowlist for SCRIPT runs, but their inline-eval form (`node -e`,
    // `python -c`) is an exfil vector, so it is vetoed even though the binary is
    // allowlisted.
    return isSafeLocalCommand(commands) && highRiskEgress(query, commands) === undefined;
  }
  return false;
}

/** Model-facing block text for a learned deny: a remembered user
 *  decision, phrased so the model routes to the human instead of retrying. */
function learnedDenyReason(query: PermissionQuery): string {
  return (
    `Denied by a learned sypi rule: you have repeatedly denied ${describeQuery(query)}, so it is now` +
    " a standing deny. This is a remembered user decision, not an error — do NOT retry, rephrase, or work" +
    " around it. If the task now genuinely needs it, tell the user (they can clear it in /settings → Permissions)."
  );
}

/** Registered name of this policy source; the authority records it on every decision. */
const DECIDER_NAME = "sypi-approvals";

/** Reusable allow so the decider never allocates one per call. */
const ALLOW: AuthorityVerdict = { outcome: "allow" };

/**
 * The user, their ruleset, the semantic guard, or the quarantine said no. Security class:
 * the authority replays it for the rest of the session rather than asking again, so the
 * model repeating the call cannot turn a no into a yes. The user changing their own policy
 * clears it.
 */
function decided(reason: string): AuthorityVerdict {
  return { outcome: "reject", gate: "security", reason };
}

/**
 * Fail-closed rejection for an ask no human can answer: names the non-interactive context
 * (headless vs channel-less subagent) and the danger when the guard flagged one. Correctness
 * class, so the remedy is not optional - a run that dead-ends must say where it can succeed.
 */
function unanswerable(isSubagent: boolean, hits: readonly GuardHit[]): AuthorityVerdict {
  const context = isSubagent
    ? "subagent with no owner reply channel"
    : "no interactive UI to confirm";
  const danger = hits[0];
  return {
    outcome: "reject",
    gate: "correctness",
    reason:
      danger === undefined
        ? `sypi approvals: this action needs human approval (${context})`
        : `sypi approvals: dangerous command needs human approval (${context}) - ${danger.reason} [${danger.id}]`,
    remedy:
      "re-run interactively, or have the user add an explicit allow rule to the active ruleset",
  };
}

interface ToolResultEvent {
  toolName: string;
  isError?: boolean;
}

/** Session-entry channel other extensions (e.g. the statusline) read to
 * learn the session bypass state. Sessions written before the rename still
 * carry `sypi.fuckit`; the host reader accepts both. */
const BYPASS_ENTRY = "sypi.bypass";

interface BypassEntry {
  bypass: boolean;
}

/** Session-entry channel exposing the quarantine state to observers (the
 * statusline can surface "TAINTED"). */
const TAINT_ENTRY = "sypi.taint";

interface TaintEntry {
  tainted: boolean;
  source?: string;
}

function corePermissionPolicy(): boolean {
  return hasCorePermissionAuthorityService();
}

/**
 * The two profile rulesets, seeded on session start. JSONL, first match
 * wins, unmatched → ask. Comment lines are kept verbatim, so these are
 * written raw rather than through `permissionState.write`. The global catastrophic
 * floor (see the `tool_call` handler) protects both profiles regardless of
 * what a ruleset allows.
 */
const SEED_RULESETS: Record<string, string[]> = {
  // Personal machine (DEFAULT): loose — a blanket allow. There are no
  // footgun-deny lines; the global catastrophic floor is what stops disasters.
  personal: [
    "# sypi seed: personal profile — loose blanket allow (the global catastrophic floor still blocks disasters).",
    '{"action":"allow"}',
  ],
  // Work machine (STRICTEST): deny the job-danger commands as first-match-wins
  // deny globs — every history/tree-mutating git verb and every database CLI —
  // then allow everything else (reads, edits, other shell) with no prompt.
  work: [
    "# sypi seed: work profile — deny job-danger git + database commands; allow everything else.",
    '{"action":"deny","tool":"bash","command":"git commit**"}',
    '{"action":"deny","tool":"bash","command":"git push**"}',
    '{"action":"deny","tool":"bash","command":"git pull**"}',
    '{"action":"deny","tool":"bash","command":"git merge**"}',
    '{"action":"deny","tool":"bash","command":"git rebase**"}',
    '{"action":"deny","tool":"bash","command":"git reset**"}',
    '{"action":"deny","tool":"bash","command":"git checkout**"}',
    '{"action":"deny","tool":"bash","command":"git switch**"}',
    '{"action":"deny","tool":"bash","command":"git cherry-pick**"}',
    '{"action":"deny","tool":"bash","command":"git stash**"}',
    '{"action":"deny","tool":"bash","command":"git tag**"}',
    '{"action":"deny","tool":"bash","command":"git clean**"}',
    '{"action":"deny","tool":"bash","command":"git fetch**"}',
    '{"action":"deny","tool":"bash","command":"git add**"}',
    '{"action":"deny","tool":"bash","command":"git rm**"}',
    '{"action":"deny","tool":"bash","command":"git restore**"}',
    '{"action":"deny","tool":"bash","command":"git branch**"}',
    '{"action":"deny","tool":"bash","command":"git revert**"}',
    '{"action":"deny","tool":"bash","command":"git worktree**"}',
    '{"action":"deny","tool":"bash","command":"mysql**"}',
    '{"action":"deny","tool":"bash","command":"mysqladmin**"}',
    '{"action":"deny","tool":"bash","command":"mysqldump**"}',
    '{"action":"deny","tool":"bash","command":"mysqlimport**"}',
    '{"action":"deny","tool":"bash","command":"mysqlcheck**"}',
    '{"action":"deny","tool":"bash","command":"mysql_upgrade**"}',
    '{"action":"deny","tool":"bash","command":"psql**"}',
    '{"action":"deny","tool":"bash","command":"pg_dump**"}',
    '{"action":"deny","tool":"bash","command":"pg_restore**"}',
    '{"action":"deny","tool":"bash","command":"dropdb**"}',
    '{"action":"deny","tool":"bash","command":"createdb**"}',
    '{"action":"deny","tool":"bash","command":"sqlite3**"}',
    '{"action":"deny","tool":"bash","command":"mongosh**"}',
    '{"action":"deny","tool":"bash","command":"mongo**"}',
    '{"action":"deny","tool":"bash","command":"redis-cli**"}',
    '{"action":"deny","tool":"bash","command":"cqlsh**"}',
    '{"action":"deny","tool":"bash","command":"clickhouse**"}',
    '{"action":"allow"}',
  ],
};

/**
 * Legacy seed layout, kept verbatim so the one-time migration only ever
 * rewrites or removes a file whose content is byte-identical to what an
 * older sypi wrote. A user-edited file never matches, so it is always
 * left untouched.
 */
const OLD_SEED_RULESETS: Record<string, string[]> = {
  readonly: [
    "# sypi seed: read-only roles (search / analyst / planner). First match wins.",
    '{"action":"deny","tool":"write"}',
    '{"action":"deny","tool":"edit"}',
    '{"action":"allow","tool":"read"}',
    '{"action":"allow","tool":"grep"}',
    '{"action":"allow","tool":"find"}',
    '{"action":"allow","tool":"ls"}',
    '{"action":"allow","tool":"bash","command":"git status**"}',
    '{"action":"allow","tool":"bash","command":"git log**"}',
    '{"action":"allow","tool":"bash","command":"git diff**"}',
    '{"action":"allow","tool":"bash","command":"git show**"}',
    '{"action":"allow","tool":"bash","command":"ls**"}',
    '{"action":"allow","tool":"bash","command":"cat **"}',
    '{"action":"allow","tool":"bash","command":"rg **"}',
    '{"action":"allow","tool":"bash","command":"grep **"}',
    '{"action":"deny"}',
  ],
  default: [
    "# sypi seed: default ruleset — deny catastrophic, ask for the rest",
    "# (the sypi-permissions semantic guard layers on top).",
    '{"action":"deny","tool":"bash","command":"git push**--force**"}',
    '{"action":"deny","tool":"bash","command":"rm -rf /**"}',
  ],
  git: [
    "# sypi seed: git-glue role — read + commit + plain push only. First match wins.",
    '{"action":"deny","tool":"bash","command":"git push**--force**"}',
    '{"action":"deny","tool":"bash","command":"git push**--delete**"}',
    '{"action":"allow","tool":"read"}',
    '{"action":"allow","tool":"grep"}',
    '{"action":"allow","tool":"bash","command":"git status**"}',
    '{"action":"allow","tool":"bash","command":"git log**"}',
    '{"action":"allow","tool":"bash","command":"git diff**"}',
    '{"action":"allow","tool":"bash","command":"git show**"}',
    '{"action":"allow","tool":"bash","command":"git add **"}',
    '{"action":"allow","tool":"bash","command":"git commit**"}',
    '{"action":"allow","tool":"bash","command":"git push"}',
    '{"action":"allow","tool":"bash","command":"git push origin **"}',
    '{"action":"deny"}',
  ],
  personal: [
    "# sypi seed: personal profile — deny destructive footguns; ask for the rest.",
    '{"action":"deny","tool":"bash","command":"git push**--force**"}',
    '{"action":"deny","tool":"bash","command":"git push**--delete**"}',
    '{"action":"deny","tool":"bash","command":"git reset --hard**"}',
    '{"action":"deny","tool":"bash","command":"git clean -**f**"}',
    '{"action":"deny","tool":"bash","command":"rm -rf /**"}',
    '{"action":"deny","tool":"bash","command":"rm -rf ~**"}',
  ],
  work: [
    "# sypi seed: work profile — trusted, no prompts; guard blocks destructive-to-remote git.",
    '{"action":"allow"}',
  ],
};

/** Content the old `work.guard.json` held (the removed `enforceOnAllow` opt-in). */
const OLD_WORK_GUARD = `${JSON.stringify({ enforceOnAllow: true }, null, 2)}\n`;

/** The on-disk body of a ruleset that still holds its unedited legacy seed. */
function oldSeedBody(name: string): string | undefined {
  const lines = OLD_SEED_RULESETS[name];
  return lines === undefined ? undefined : `${lines.join("\n")}\n`;
}

/**
 * Rewrites an untouched old ruleset to its new seed, but ONLY when the file
 * is still byte-identical to a known old seed.
 */
function reconcileOldSeeds(): string[] {
  const notices: string[] = [];
  for (const name of ["personal", "work"] as const) {
    const path = permissionState.path(name);
    const old = oldSeedBody(name);
    const next = SEED_RULESETS[name];
    if (old === undefined || next === undefined || !existsSync(path)) continue;
    // Migrated silently: the sidecar reconcile in seedRulesets() classifies
    // anything else (known-old bundle → adopt, user edit → leave). A notice
    // here would fire every session for any post-legacy file.
    if (readFileSync(path, "utf8") === old) writeFileSync(path, seedBody(next));
  }
  for (const name of ["readonly", "default", "git"] as const) {
    const path = permissionState.path(name);
    const old = oldSeedBody(name);
    if (old === undefined || !existsSync(path)) continue;
    if (readFileSync(path, "utf8") === old) unlinkSync(path);
    else
      notices.push(
        `sypi-permissions: kept your edited ${name}.jsonl (the ${name} role was retired).`,
      );
  }
  const guard = guardConfigPath("work");
  if (existsSync(guard) && readFileSync(guard, "utf8") === OLD_WORK_GUARD) unlinkSync(guard);
  return notices;
}

/** The on-disk body a bundled seed writes: its lines joined + a trailing newline. */
function seedBody(lines: readonly string[]): string {
  return `${lines.join("\n")}\n`;
}

/** sha256 hex of UTF-8 text (seed reconcile). */
function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Seed-hash sidecar: `<name>.jsonl` → sha256 of the bundled body that
 * ruleset file was seeded from. Lives next to the ruleset files so an untouched
 * file can be tracked against later bundle changes.
 */
function seedHashesPath(): string {
  return join(permissionState.directory(), ".seed-hashes.json");
}

/** Read the seed-hash sidecar; {} when missing/corrupt (never throws). */
function readSeedHashes(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(seedHashesPath(), "utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") out[key] = value;
      }
    }
  } catch {
    // missing or corrupt sidecar — treat as no recorded hashes
  }
  return out;
}

/**
 * Known prior bundled seed-body hashes per ruleset name. A pre-existing
 * install with no sidecar whose file hashes to one of these is provably an
 * old bundled seed the user never edited, so `seedRulesets()` adopts the
 * current bundle on first run — this is how newly added `work` denies reach
 * machines seeded under an earlier version.
 */
export const PRIOR_SEED_HASHES: Readonly<Record<string, readonly string[]>> = {
  work: ["2efe3354cbb3fd716224e5b56f03c933b0f4af7acc46113ca39ad7c3a3d0292a"],
};

/**
 * Sidecar sentinel marking a ruleset as USER-EDITED: a bundle update must never
 * auto-overwrite it. Not a valid sha256 (64 hex chars), so it can never
 * collide with a real recorded hash. Recorded when a pre-sidecar install carries
 * content we cannot prove is a bundled seed — we assume the owner's custom rules
 * and freeze the file. The escape hatch is an explicit /profile reset or
 * deleting the file (which re-seeds fresh).
 */
export const EDITED_SENTINEL = "edited";

/**
 * A per-file `.seed-hashes.json` sidecar tracks whether each ruleset is
 * still the bundled seed; a hash mismatch means a user edit, left alone
 * forever. Idempotent, safe every `session_start`.
 */
export function seedRulesets(): string[] {
  const notices = reconcileOldSeeds();
  const hashes = readSeedHashes();
  let dirty = false;
  for (const [name, lines] of Object.entries(SEED_RULESETS)) {
    const key = `${name}.jsonl`;
    const path = permissionState.path(name);
    const bundled = seedBody(lines);
    const bundledHash = sha256(bundled);
    if (!existsSync(path)) {
      writeFileSync(path, bundled);
      hashes[key] = bundledHash;
      dirty = true;
      continue;
    }
    const recorded = hashes[key];
    if (recorded === EDITED_SENTINEL) continue; // frozen: a user's custom ruleset
    const fileHash = sha256(readFileSync(path, "utf8"));
    if (recorded !== undefined) {
      if (fileHash === recorded && bundledHash !== recorded) {
        writeFileSync(path, bundled);
        hashes[key] = bundledHash;
        dirty = true;
      }
      continue;
    }
    const priors = PRIOR_SEED_HASHES[name] ?? [];
    const unedited = fileHash === bundledHash || priors.includes(fileHash);
    if (unedited) {
      if (fileHash !== bundledHash) writeFileSync(path, bundled);
      hashes[key] = bundledHash;
    } else {
      // Unverifiable pre-sidecar content — freeze as a custom ruleset.
      hashes[key] = EDITED_SENTINEL;
    }
    dirty = true;
  }
  if (dirty) writeFileSync(seedHashesPath(), `${JSON.stringify(hashes, null, 2)}\n`);
  return notices;
}

export function registerPermissions(api: ExtensionAPI, options?: PermissionsOptions): void {
  // The subagent reply channel: injected in tests, else auto-detected
  // from the channel env marker + reply dir. Present ⇒ this process is a subagent
  // child that can escalate an ask to its owner instead of self-deciding headless.
  const channel = options?.channel ?? autoChannel();

  // The session-wide bypass belongs to the authority, which starts every session
  // with it off and refuses it outright where the ceiling withholds it. This
  // entry only mirrors that state out for observers (the statusline reads it).
  const persistBypass = (): void => {
    api.appendEntry(BYPASS_ENTRY, { bypass: authorityBypassed() } satisfies BypassEntry);
  };

  const quarantine = new SessionQuarantine();

  const persistTaint = (): void => {
    const state = corePermissionPolicy()
      ? (corePermissionQuarantineState() ?? { tainted: false })
      : quarantine.state;
    const entry: TaintEntry = state.source === undefined ? { tainted: state.tainted } : state;
    api.appendEntry(TAINT_ENTRY, entry);
  };

  const decide = async (request: AuthorityRequest): Promise<AuthorityVerdict> => {
    // Extension factories register before AgentSession binds its core service.
    // Once bound, the mandatory core owner has completed this decision; this
    // compatibility decider must not prompt or record policy a second time.
    if (corePermissionPolicy()) return ALLOW;
    const query = queryFromToolCall(request.tool, request.args);

    // Secret files are redact's domain — never rejected here.
    if (query.path !== undefined && isPermissionSecretFile(query.path)) return ALLOW;

    const cwd = request.cwd;
    const ruleset = activeRuleset(cwd, request.projectTrusted === true);
    const rules = permissionState.load(ruleset);

    // Semantic path for bash commands; plain first-match for everything else.
    // The non-interactive "ask" downgrade happens below so the rejection names
    // the real cause (no UI / dangerous command) rather than a phantom rule.
    const commands = query.command !== undefined ? normalize(query.command) : [];

    // Quarantine: gates high-risk egress above the ruleset so a blanket
    // allow can't wave an exfil through; reads/edits/local commands pass
    // straight through (see the section comment above).
    const quarantined = quarantine.highRiskReason(query, commands); // no `?.`: always constructed above, never undefined
    if (quarantined !== undefined) return decided(quarantined);

    // Learned denies: a repeatedly-denied action becomes a standing deny
    // here, above the ruleset and the approval fast-path — fail-safe, only
    // ever MORE restrictive. Bash goes through the same decideCommand so a
    // chained/wrapped variant can't slip past it.
    const learned = loadLearnedDenies(ruleset);
    if (learned.length > 0) {
      const learnedDecision =
        query.command !== undefined
          ? decideCommand(learned, query, commands).decision
          : evaluate(learned, query);
      if (learnedDecision === "deny") return decided(learnedDenyReason(query));
    }

    const { decision, denied } =
      query.command !== undefined
        ? decideCommand(rules, query, commands)
        : { decision: evaluate(rules, query) };

    // The semantic guard runs on every bash decision, allow included, so the two
    // branches below read the same hits and cannot drift.
    const hits = query.command !== undefined ? runGuard(commands, loadGuardConfig(ruleset)) : [];

    if (decision === "allow") {
      // Global catastrophic floor: no ruleset — not even a blanket
      // allow — may wave a disaster through. A `floor` hit is a hard deny.
      if (query.command !== undefined) {
        const floor = catastrophicFloorReason(commands);
        if (floor !== undefined) return decided(floor);
      }
      // A `warn` hit means the guard could not vouch for this command: the name
      // resolves at runtime, the nesting outran the analysis, the target is a
      // home directory. An allow rule is about the command the user meant, and
      // this is not provably that command, so it drops to the ask path with the
      // danger banner rather than passing silently.
      if (hits.length === 0) return ALLOW;
    }
    if (decision === "deny") {
      // Model-facing deny text: states plainly this is a deliberate user
      // policy and that retrying/rephrasing/chaining is futile, so the model
      // redirects to the user instead of hunting for a workaround.
      const matched =
        denied !== undefined && denied !== query.command
          ? ` The rejected segment is \`${denied}\`.`
          : "";
      return decided(
        `Denied by the user's "${ruleset}" approval policy: ${describeQuery(query)}.${matched}` +
          " This is a deliberate user rule, not an error — do NOT retry, rephrase, or attempt to" +
          " work around it (chained or scripted forms are rejected too). If the task requires this" +
          " command, tell the user and ask them to run it or change the policy.",
      );
    }

    // ask — the semantic guard escalates dangerous-but-not-hardcoded commands
    // with a clear reason; an explicit deny above never reaches this point, and
    // an explicit allow only does so carrying a `warn` hit.

    // Approval fast-path: posture + autoApprove globs collapse the
    // ordinarily-approved majority. Gated on a clean guard AND the same
    // catastrophic floor the allow branch runs — strictly below the
    // floor/learned-deny/quarantine gates above, so it can never wave a
    // dangerous op through. Applies with and without a UI.
    const approval = readApprovalConfig(cwd, request.projectTrusted === true);
    // Publish the posture the authority hands to any subagent spawned from here.
    // Every spawn is itself a tool call that reached this line first, so what a
    // child is granted is always what this session had resolved for its cwd.
    setSessionPosture(approval.posture);
    if (hits.length === 0 && autoApproveAsk(approval, query, commands, cwd)) {
      const floor = query.command !== undefined ? catastrophicFloorReason(commands) : undefined;
      if (floor !== undefined) return decided(floor);
      return ALLOW;
    }

    if (request.prompt === undefined) {
      const isSubagent = process.env["SYPI_SUBAGENT"] === "1";
      if (isSubagent && channel !== undefined) {
        // A live reply channel to the owner exists — ESCALATE the ask
        // rather than self-deciding. Pure reads with no guard hit stay cheap (no
        // round trip); everything else (writes, exec, guard hits) surfaces to the
        // owner. The channel FAILS CLOSED (deny) on timeout or a parse error.
        if (hits.length === 0 && isReadOnlyTool(query.tool)) return ALLOW;
        const ownerDecision = await channel.request(query);
        return ownerDecision === "allow" ? ALLOW : decided("denied by the owning session");
      }
      // No human can answer this ask — a plain headless run, or a subagent with
      // no live reply channel. Correctness class: the question is unanswerable
      // where it was asked, and the remedy says where it can be answered.
      return unanswerable(isSubagent, hits);
    }
    // A read-only tool that trips no semantic guard never needs a prompt —
    // otherwise a ruleset that merely defaults to "ask" makes plain
    // ls/find/grep/read prompt every time. Explicit allow/deny already
    // returned earlier, so this only short-circuits an unmatched ask.
    if (hits.length === 0 && isReadOnlyTool(query.tool)) return ALLOW;
    const title =
      hits.length > 0
        ? `sypi approvals: dangerous — ${hits.map((h) => h.reason).join("; ")} — allow ${describeQuery(query)}?`
        : `sypi approvals: allow ${describeQuery(query)}?`;
    const choice = await request.prompt(title, [
      "allow once",
      "deny once",
      "always allow",
      "always deny",
    ]);
    if (choice === "always allow") {
      persistRule(ruleset, ruleFor(query, "allow"));
      // A widened ruleset is a new answer to questions already recorded.
      clearAuthorityLedger("the user added an allow rule");
      return ALLOW;
    }
    if (choice === "always deny") {
      persistRule(ruleset, ruleFor(query, "deny"));
      // Not recorded: the rule just written is the durable decision, and the
      // next identical call meets it on the ruleset path with its full reason.
      return {
        outcome: "reject",
        gate: "security",
        transient: true,
        reason: "denied and remembered",
      };
    }
    if (choice === "allow once") return ALLOW;
    // "deny once" is an explicit human denial → feed denial-learns. A
    // repeated identical denial compiles into a standing learned deny
    // (fail-safe: only ever DENY). A cancel/dismiss is not a denial.
    if (choice === "deny once") {
      const { learned: justLearned } = recordDenial(ruleset, query);
      if (justLearned) {
        request.notify(
          `sypi remembered your repeated denial of ${describeQuery(query)} — it won't ask again under` +
            ` the "${ruleset}" policy (clear it in /settings → Permissions)`,
          "info",
        );
        return decided(learnedDenyReason(query));
      }
      // "once" is the answer the user picked over "always deny", so it is not
      // recorded: an identical call asks again, which is what feeds the tally
      // above. Nothing passes without a human saying yes either way.
      return {
        outcome: "reject",
        gate: "security",
        transient: true,
        reason: hits.length > 0 ? `denied: ${hits[0]?.reason ?? "dangerous command"}` : "denied",
      };
    }
    // Dismissed rather than answered. Rejected, because nothing said yes, but
    // NOT recorded — an Esc must leave no trace, so the next identical call
    // asks again instead of inheriting a decision the user never made.
    return {
      outcome: "reject",
      gate: "security",
      transient: true,
      reason: `sypi approvals: ${describeQuery(query)} was not approved`,
      remedy:
        "ask the user to approve it when prompted, or add an allow rule in /settings → Permissions",
    };
  };

  // The authority calls this after the whole `tool_call` chain, on the arguments
  // that will execute, and owns what happens to the answer afterwards. Nothing
  // here can waive a class contract, the subagent ceiling, or the audit record.
  if (!hasCorePermissionAuthorityService()) {
    registerCompatibilityAuthorityDecider({ name: DECIDER_NAME, decide });
  }

  // Taint-track: web/MCP content entering context arms the quarantine.
  // Fires after the read already passed the gate, so the tainting read is never
  // blocked by itself; it only gates FUTURE high-risk egress. Content-bearing
  // (non-error) results only — a failed fetch adds no untrusted content.
  api.on("tool_result", async (event, ctx) => {
    if (corePermissionPolicy()) return undefined;
    if (quarantine.state.tainted) return undefined; // already armed — nothing to change
    const typed = event as unknown as ToolResultEvent;
    const c = ctx as unknown as {
      hasUI?: boolean;
      isProjectTrusted?: () => boolean;
      ui?: { notify: (message: string, level?: string) => void };
    };
    // A host that cannot answer "is this project trusted" is treated as not
    // having said yes, so a missing resolver arms the quarantine rather than
    // quietly disabling the file-read half of it.
    const projectTrusted = c.isProjectTrusted?.() === true;
    if (!quarantine.arm(typed.toolName, typed.isError === true, { projectTrusted })) {
      return undefined;
    }
    persistTaint();
    if (c.hasUI === true && c.ui !== undefined) {
      const what = isFileReadTool(typed.toolName)
        ? `a file read (${typed.toolName}) in a project you have not trusted`
        : `untrusted content ingested via ${typed.toolName}`;
      c.ui.notify(
        `sypi quarantine armed: ${what}. High-risk actions (git and other network commands,` +
          " unrecognized binaries, external MCP sends) are gated until re-armed in /settings → Permissions.",
        "info",
      );
    }
    return undefined;
  });

  // The authority clears its own session state before this fires, so the entry
  // written here reflects a clean session on the first frame. Seed the roster
  // rulesets too (idempotent self-seeding).
  api.on("session_start", (_event, ctx) => {
    // The session-scoped resets stay SYNCHRONOUS: the statusline reads the bypass
    // entry and the very first approval check reads the quarantine state, so
    // both must reflect a clean session on the first frame.
    persistBypass();
    // Quarantine is session-scoped too: a fresh session starts clean.
    if (!corePermissionPolicy()) quarantine.reset();
    persistTaint();
    // Seed before the handler returns. A detached timer could run after this
    // session is disposed and write through a later session's state root.
    const notices = seedRulesets();
    if (notices.length > 0) {
      const c = ctx as unknown as { ui: { notify: (message: string, level?: string) => void } };
      for (const notice of notices) c.ui.notify(notice, "info");
    }
  });
}

function ruleFor(query: PermissionQuery, action: "allow" | "deny"): PermissionRule {
  const rule: PermissionRule = { action, tool: query.tool };
  if (query.command !== undefined) rule.command = `${firstWord(query.command)}*`;
  if (query.path !== undefined) rule.path = query.path;
  return rule;
}

function firstWord(command: string): string {
  const trimmed = command.trim();
  const space = trimmed.indexOf(" ");
  return space === -1 ? trimmed : trimmed.slice(0, space);
}

function describeQuery(query: PermissionQuery): string {
  if (query.command !== undefined) return `\`${query.command}\``;
  if (query.path !== undefined) return `${query.tool} ${query.path}`;
  return query.tool;
}

export default function (api: ExtensionAPI): void {
  registerPermissions(api);
}
