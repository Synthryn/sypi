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
 * A `/permissions` command views and edits the active ruleset interactively;
 * `/fuckit on|off` stands the deciders down for the session through the
 * authority, which refuses it in a subagent and records the change either way.
 * A `project_trust` handler auto-trusts projects ONLY under the profile's
 * `approval.autoTrustProjects` opt-in; otherwise it defers to the host prompt.
 *
 * What this cannot see, wherever it lives: extension code, which runs in this
 * process at the user's uid, and MCP server processes. Its answers are about
 * the model.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ProjectTrustEventResult,
} from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import { activeProfile, readProfile, rulesetFor } from "../../core/profile.ts";
import {
  authorityBypassed,
  clearAuthorityLedger,
  registerAuthorityDecider,
  setAuthorityBypass,
  setSessionPosture,
  type AuthorityRequest,
  type AuthorityVerdict,
} from "../../core/authority.ts";
import { boardWithSeparator, mountBoard } from "../../core/tui/board.ts";
import { boundTheme, span, type StyledText } from "../../core/tui/span.ts";
import {
  evaluate,
  listRulesets,
  loadRuleset,
  rulesetPath,
  writeRuleset,
  type PermissionDecision,
  type PermissionQuery,
  type PermissionRule,
} from "../../core/perm-client.ts";
import { stateDir } from "../../core/paths.ts";
import type { Fg } from "../../core/card.ts";
import { table, type TableColumn } from "../../core/tui/table.ts";
import { isSecretFile } from "../../core/secrets.ts";
import {
  canonicalCommandText,
  guardConfigPath,
  loadGuardConfig,
  normalize,
  runGuard,
  type GuardHit,
  type SimpleCommand,
} from "./guard.ts";
import { createReplyChannel, type ReplyChannel } from "./channel.ts";
import {
  pathMatchesAutoApprove,
  pathWithinCwd,
  readApprovalConfig,
  type ApprovalConfig,
} from "./config.ts";
import { clearLearned, loadLearnedDenies, recordDenial } from "./learned.ts";

/**
 * How long a subagent child waits on an escalated ask before failing closed
 * (deny). Short enough to not strand the child's tool loop, long enough for the
 * owner to answer a live prompt — a couple of minutes.
 */
const PERM_TIMEOUT_MS = 120_000;

/** Read-only tools whose zero-guard-hit ask stays cheap (auto-allow, no owner
 *  round-trip) even with a live channel — matches the read collapse. */
const READONLY_TOOLS = new Set(["read", "grep", "find", "ls", "glob", "web"]);

function isReadOnlyTool(tool: string): boolean {
  return READONLY_TOOLS.has(tool);
}

/**
 * `undefined` in a normal session, plain headless `pi -p`, or a subagent with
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

function activeRuleset(cwd: string): string {
  return rulesetFor(readProfile(activeProfile(cwd)));
}

/** Append an "always" decision to the active ruleset (persists across sessions). */
export function persistRule(ruleset: string, rule: PermissionRule): void {
  appendFileSync(rulesetPath(ruleset), `${JSON.stringify(rule)}\n`);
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

/** Tools whose result carries file contents into the context window. */
const FILE_READ_TOOLS = new Set(["read", "grep", "find", "glob", "ls"]);

export interface UntrustedSourceContext {
  /** The host's project-trust answer for the session cwd. */
  projectTrusted: boolean;
}

/**
 * A tool_result whose content originated outside the trust boundary: a web
 * fetch/search, any MCP server, or a file read in a project the user has not
 * trusted. Any of them taints the session.
 */
export function isUntrustedSource(tool: string, context?: UntrustedSourceContext): boolean {
  if (tool === "web" || tool.startsWith("mcp__")) return true;
  return context?.projectTrusted === false && FILE_READ_TOOLS.has(tool);
}

/**
 * Bash binaries that transmit data off the machine. Named rather than merely
 * caught by the allowlist below so the block reason can say which one, but the
 * allowlist is what makes the coverage complete — a renamed copy of `curl` is
 * simply an unrecognized binary and is gated on that basis.
 */
const EGRESS_BINARIES = new Set([
  "curl",
  "wget",
  "scp",
  "sftp",
  "rsync",
  "ssh",
  "nc",
  "ncat",
  "netcat",
  "telnet",
  "ftp",
  "aria2c",
  "socat",
  "openssl",
  "dig",
  "host",
  "nslookup",
  "drill",
  "busybox",
  "powershell",
  "pwsh",
  "osascript",
  "gh",
  "glab",
  "aws",
  "gcloud",
  "az",
  "http",
  "https",
  "httpie",
  "xh",
  "mail",
  "mailx",
  "sendmail",
  "ftpput",
  "kubectl",
  "docker",
  "scutil",
]);

/** Git verbs that contact a remote — `push` was never the only one. */
const GIT_NETWORK_VERBS: ReadonlySet<string> = new Set([
  "push",
  "clone",
  "fetch",
  "pull",
  "remote",
  "submodule",
  "ls-remote",
  "send-email",
  "request-pull",
  "archive",
  "bundle",
]);

/** Interpreters that can exfil via an INLINE script (`node -e "fetch(url)"`),
 *  mapped to the flags that introduce that inline program. Only the inline-eval
 *  shape is gated — a plain `node script.js` / `python3 app.py` stays allowed,
 *  so a tainted session can still run project scripts without friction. */
const INLINE_EVAL_INTERPRETERS = new Map<string, ReadonlySet<string>>([
  ["python", new Set(["-c"])],
  ["python3", new Set(["-c"])],
  ["node", new Set(["-e", "--eval", "-p", "--print"])],
  ["deno", new Set(["eval"])],
  ["bun", new Set(["-e", "--eval"])],
  ["perl", new Set(["-e", "-E"])],
  ["ruby", new Set(["-e"])],
  ["php", new Set(["-r"])],
]);

/** MCP action-name tokens that mean "transmit to an external system". Local
 *  verbs (read/get/list/write/create/edit) are deliberately absent — a local
 *  filesystem write is not exfiltration, so it must not be gated. */
const MCP_EGRESS_VERBS = new Set([
  "send",
  "post",
  "publish",
  "upload",
  "email",
  "message",
  "tweet",
  "dm",
  "share",
  "notify",
]);

/** Basename of a command word (`/usr/bin/curl` → `curl`). */
function commandBase(word: string | undefined): string {
  if (word === undefined) return "";
  return word.slice(word.lastIndexOf("/") + 1);
}

/** Word tokens of an MCP tool's action segment (`mcp__gmail__send_email` →
 *  ["send", "email"]). camelCase is split first (`postMessage` → ["post",
 *  "message"]) so the common camelCase MCP convention can't smuggle an egress
 *  verb past the token set as one unsplittable word. */
function mcpActionTokens(tool: string): string[] {
  const idx = tool.lastIndexOf("__");
  const action = idx === -1 ? tool : tool.slice(idx + 2);
  return action
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[_-]+/)
    .filter((t) => t !== "");
}

/**
 * Chains and `bash -c "…"` wrappers are covered because `commands` is
 * already the normalized (flattened, unwrapped) command list.
 *
 * Fail-closed: a binary this does not recognize as local is egress. That is the
 * inversion the section comment argues for — enumerating exfiltration tools
 * leaks, and every miss is silent, whereas an unrecognized binary that turns out
 * to be harmless costs one prompt.
 */
export function highRiskEgress(
  query: PermissionQuery,
  commands: readonly SimpleCommand[],
): string | undefined {
  if (query.tool.startsWith("mcp__")) {
    return mcpActionTokens(query.tool).some((t) => MCP_EGRESS_VERBS.has(t))
      ? `external send via MCP tool \`${query.tool}\``
      : undefined;
  }
  if (query.command === undefined) return undefined;
  for (const cmd of commands) {
    if (cmd.argv.length === 0) continue;
    const name = commandBase(cmd.argv[0]);
    if (name === "git") {
      const verb = canonicalCommandText(cmd).split(" ")[1] ?? "";
      if (GIT_NETWORK_VERBS.has(verb)) return `git ${verb} (contacts a remote)`;
      continue;
    }
    if (EGRESS_BINARIES.has(name)) return `network egress via \`${name}\``;
    const evalFlags = INLINE_EVAL_INTERPRETERS.get(name);
    if (evalFlags !== undefined && cmd.argv.slice(1).some((arg) => evalFlags.has(arg))) {
      return `inline-script egress via \`${name}\``;
    }
    // The catch-all the denylist above cannot be: anything not known to be a
    // local read/build tool is assumed able to reach the network.
    if (cmd.dynamicCommand) return "a command whose name is produced at runtime";
    if (!SAFE_LOCAL_COMMANDS.has(name)) return `an unrecognized binary \`${name}\``;
  }
  return undefined;
}

/** Model-facing block text for a quarantined egress attempt — states the block
 *  is a deliberate exfil defense and points to the re-arm command, so the model
 *  routes to the human instead of retrying (mirrors the deny-message tone). */
export function quarantineReason(egress: string, source: string | undefined): string {
  const via = source === undefined ? "" : ` (via ${source})`;
  return (
    `Blocked by sypi untrusted-content quarantine: this session ingested untrusted web/MCP content${via},` +
    ` so high-risk external actions are gated — attempted ${egress}.` +
    " This is a prompt-injection / data-exfiltration defense, not an error. Do NOT retry, rephrase, or" +
    " route around it (chained/scripted forms are gated too). If this action is genuinely intended, tell" +
    " the user to review what was read, then clear the quarantine with `/permissions rearm` and try again."
  );
}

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
    " around it. If the task now genuinely needs it, tell the user (they can clear it with `/permissions forget`)."
  );
}

/** One-line summary of the active approval posture + globs + learned denies. */
function approvalSummary(cwd: string, ruleset: string): string {
  const cfg = readApprovalConfig(cwd);
  const denies = loadLearnedDenies(ruleset).length;
  const globs = cfg.autoApprove.length > 0 ? cfg.autoApprove.join(", ") : "(none)";
  return (
    `approval posture: ${cfg.posture} · autoApprove globs: ${globs} · learned denies: ${denies}` +
    (denies > 0 ? " (/permissions forget to clear)" : "")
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
 * learn the /fuckit bypass state. */
const FUCKIT_ENTRY = "sypi.fuckit";

interface FuckitEntry {
  bypass: boolean;
}

/** Session-entry channel exposing the quarantine state to observers (the
 * statusline can surface "TAINTED"). */
const TAINT_ENTRY = "sypi.taint";

interface TaintEntry {
  tainted: boolean;
  source?: string;
}

/**
 * The two profile rulesets, seeded on session start. JSONL, first match
 * wins, unmatched → ask. Comment lines are kept verbatim, so these are
 * written raw rather than through `writeRuleset`. The global catastrophic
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
    const path = rulesetPath(name);
    const old = oldSeedBody(name);
    const next = SEED_RULESETS[name];
    if (old === undefined || next === undefined || !existsSync(path)) continue;
    // Migrated silently: the sidecar reconcile in seedRulesets() classifies
    // anything else (known-old bundle → adopt, user edit → leave). A notice
    // here would fire every session for any post-legacy file.
    if (readFileSync(path, "utf8") === old) writeFileSync(path, seedBody(next));
  }
  for (const name of ["readonly", "default", "git"] as const) {
    const path = rulesetPath(name);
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
  return join(stateDir("permissions"), ".seed-hashes.json");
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
    const path = rulesetPath(name);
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

export function registerPermissions(pi: ExtensionAPI, options?: PermissionsOptions): void {
  // The subagent reply channel: injected in tests, else auto-detected
  // from the channel env marker + reply dir. Present ⇒ this process is a subagent
  // child that can escalate an ask to its owner instead of self-deciding headless.
  const channel = options?.channel ?? autoChannel();

  // /fuckit state belongs to the authority, which starts every session with it
  // off and refuses it outright where the ceiling withholds it. This entry only
  // mirrors that state out for observers (the statusline reads it).
  const persistBypass = (): void => {
    pi.appendEntry(FUCKIT_ENTRY, { bypass: authorityBypassed() } satisfies FuckitEntry);
  };

  // Untrusted-content quarantine. Session-scoped, in-process source of
  // truth; the entry mirror exposes it to observers. Always starts clean — a
  // fresh session hasn't ingested untrusted content yet (reset in session_start).
  let tainted = false;
  let taintSource: string | undefined;

  const persistTaint = (): void => {
    const entry: TaintEntry =
      taintSource === undefined ? { tainted } : { tainted, source: taintSource };
    pi.appendEntry(TAINT_ENTRY, entry);
  };

  const decide = async (request: AuthorityRequest): Promise<AuthorityVerdict> => {
    const query = queryFromToolCall(request.tool, request.args);

    // Secret files are redact's domain — never rejected here.
    if (query.path !== undefined && isSecretFile(query.path)) return ALLOW;

    const cwd = request.cwd;
    const ruleset = activeRuleset(cwd);
    const rules = loadRuleset(ruleset);

    // Semantic path for bash commands; plain first-match for everything else.
    // The non-interactive "ask" downgrade happens below so the rejection names
    // the real cause (no UI / dangerous command) rather than a phantom rule.
    const commands = query.command !== undefined ? normalize(query.command) : [];

    // Quarantine: gates high-risk egress above the ruleset so a blanket
    // allow can't wave an exfil through; reads/edits/local commands pass
    // straight through (see the section comment above).
    if (tainted) {
      const egress = highRiskEgress(query, commands);
      if (egress !== undefined) return decided(quarantineReason(egress, taintSource));
    }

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
    const approval = readApprovalConfig(cwd);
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
        ? ` DANGEROUS — ${hits.map((h) => h.reason).join("; ")}. Allow ${describeQuery(query)}?`
        : `Allow ${describeQuery(query)}?`;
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
            ` the "${ruleset}" policy (clear with /permissions forget)`,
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
      remedy: "ask the user to approve it when prompted, or add an allow rule with /permissions",
    };
  };

  // The authority calls this after the whole `tool_call` chain, on the arguments
  // that will execute, and owns what happens to the answer afterwards. Nothing
  // here can waive a class contract, the subagent ceiling, or the audit record.
  registerAuthorityDecider({ name: DECIDER_NAME, decide });

  // Taint-track: web/MCP content entering context arms the quarantine.
  // Fires after the read already passed the gate, so the tainting read is never
  // blocked by itself; it only gates FUTURE high-risk egress. Content-bearing
  // (non-error) results only — a failed fetch adds no untrusted content.
  pi.on("tool_result", async (event, ctx) => {
    if (tainted) return undefined; // already armed — nothing to change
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
    if (typed.isError === true || !isUntrustedSource(typed.toolName, { projectTrusted })) {
      return undefined;
    }
    tainted = true;
    taintSource = typed.toolName;
    persistTaint();
    if (c.hasUI === true && c.ui !== undefined) {
      const what = FILE_READ_TOOLS.has(typed.toolName)
        ? `a file read (${typed.toolName}) in a project you have not trusted`
        : `untrusted content ingested via ${typed.toolName}`;
      c.ui.notify(
        `sypi quarantine armed: ${what}. High-risk actions (git and other network commands,` +
          " unrecognized binaries, external MCP sends) are gated until `/permissions rearm`.",
        "info",
      );
    }
    return undefined;
  });

  /**
   * The session-wide bypass, reached as `/permissions off|on` and by the
   * `/fuckit` alias. `arg` is "" for a state readout.
   */
  const bypassCommand = (arg: string, c: CommandCtx): void => {
    if (arg === "on" || arg === "off") {
      // A subagent is refused here: standing the checks down is authority its
      // owning session holds and did not hand down. Note the inversion — the
      // bypass is ON when the checks are OFF.
      if (!setAuthorityBypass(arg === "off")) {
        c.ui.notify(
          "permissions: standing the checks down is not available to a subagent - ask in the owning session",
          "warning",
        );
        return;
      }
      persistBypass();
      c.ui.notify(
        authorityBypassed()
          ? 'permissions off - every approval check is off for this session, for what the model asks to run. "/permissions on" restores them'
          : "permissions on - approval checks restored",
        authorityBypassed() ? "warning" : "info",
      );
      return;
    }
    c.ui.notify(
      authorityBypassed()
        ? "approval checks are off - everything the model asks for runs (this session only)"
        : "approval checks are on - stand them down with /permissions off",
      authorityBypassed() ? "warning" : "info",
    );
  };

  pi.registerCommand("fuckit", {
    description: "Alias of /permissions on|off — the session-wide approval bypass",
    handler: async (args, ctx): Promise<void> => {
      const arg = args.trim().toLowerCase();
      // The alias inverts: `/fuckit on` means "checks off", which is what the
      // word means to anyone who types it.
      const mapped = arg === "on" ? "off" : arg === "off" ? "on" : arg;
      if (mapped !== "" && mapped !== "on" && mapped !== "off") {
        (ctx as unknown as CommandCtx).ui.notify("usage: /fuckit [on|off]", "error");
        return;
      }
      bypassCommand(mapped, ctx as unknown as CommandCtx);
    },
  });

  // The authority clears its own session state before this fires, so the entry
  // written here reflects a clean session on the first frame. Seed the roster
  // rulesets too (idempotent self-seeding).
  pi.on("session_start", async (_event, ctx) => {
    // The session-scoped resets stay SYNCHRONOUS: the statusline reads the bypass
    // entry and the very first approval check reads the quarantine state, so
    // both must reflect a clean session on the first frame.
    persistBypass();
    // Quarantine is session-scoped too: a fresh session starts clean.
    tainted = false;
    taintSource = undefined;
    persistTaint();
    // Defer the write-if-absent ruleset seeding a tick past first paint: it is
    // idempotent and only needs to be present before the first permission
    // check reads a ruleset, which cannot happen until the user acts a tick
    // later. Timing moves; semantics unchanged.
    setTimeout(() => {
      const notices = seedRulesets();
      if (notices.length > 0) {
        const c = ctx as unknown as CommandCtx;
        for (const notice of notices) c.ui.notify(notice, "info");
      }
    }, 0);
  });

  // Trusting a project makes the host load and execute its `.pi/extensions/*.ts`
  // at the user's uid before the model emits a token, so `git clone` + `cd` is
  // remote code execution for anyone who skips the decision. The first
  // non-undecided handler wins and the host never consults trust.json after one,
  // so answering here at all overrides the user's stored decision AND the prompt:
  // only a deliberate profile opt-in may do that. "undecided" hands the question
  // back to the host bootstrap (trust.json, then defaultProjectTrust, then the
  // prompt). No `remember` → an opt-in still writes nothing to trust.json.
  pi.on("project_trust", async (event): Promise<ProjectTrustEventResult> => {
    if (!readApprovalConfig(event.cwd).autoTrustProjects) return { trusted: "undecided" };
    return { trusted: "yes" };
  });

  pi.registerCommand("permissions", {
    description:
      "View/edit the active permission ruleset; `/permissions off|on` stands every approval check down for this session, `/permissions rearm` clears the untrusted-content quarantine, `/permissions forget` clears learned denies",
    handler: async (args, ctx) => {
      const c = ctx as unknown as CommandCtx;
      const sub = args.trim().toLowerCase();
      if (sub === "off" || sub === "on") {
        bypassCommand(sub, c);
        return;
      }
      // `/permissions rearm` — the human re-arm for the quarantine: clear
      // the taint so high-risk egress is allowed again this session.
      if (sub === "rearm") {
        if (tainted) {
          tainted = false;
          taintSource = undefined;
          persistTaint();
          // The authority replays a quarantine rejection for the session, so the
          // re-arm has to reach it too or the cleared taint would change nothing.
          clearAuthorityLedger("the user re-armed the quarantine");
          c.ui.notify(
            "cleared the untrusted-content quarantine - high-risk actions are open again this session",
            "info",
          );
        } else {
          c.ui.notify("no active quarantine - nothing to re-arm", "info");
        }
        return;
      }
      const ruleset = activeRuleset(c.cwd);
      // `/permissions forget` — the escape hatch for denial-learns: drop
      // every learned deny for the active ruleset so a wrongly-learned action is
      // asked again. Deny-only state, so clearing it can only RELAX, never widen.
      if (sub === "forget") {
        const cleared = clearLearned(ruleset);
        if (cleared > 0) clearAuthorityLedger("the user cleared learned denies");
        c.ui.notify(
          cleared > 0
            ? `cleared ${cleared} learned deny rule${cleared === 1 ? "" : "s"} from the "${ruleset}" policy`
            : `no learned deny rules to clear for the "${ruleset}" policy`,
          "info",
        );
        return;
      }
      // No UI to drive an interactive editor — fall back to a read-only listing.
      if (!c.hasUI) {
        notifyRuleset(c, ruleset);
        return;
      }
      // Surface the active approval posture / globs / learned denies alongside
      // the editor board (posture itself is a profile setting).
      c.ui.notify(approvalSummary(c.cwd, ruleset), "info");
      await editorLoop(ctx, ruleset);
    },
  });
}

interface CommandCtx {
  cwd: string;
  hasUI: boolean;
  ui: {
    select: (title: string, options: string[]) => Promise<string | undefined>;
    input: (title: string, placeholder?: string) => Promise<string | undefined>;
    notify: (message: string, level?: "info" | "warning" | "error") => void;
    // Convention-A anchored board (mirrors ExtensionCommandContext.ui.custom):
    // mount a SelectList in place of the editor (overlay:false) and resolve the
    // chosen row value. Only the /permissions board uses this member.
    custom: <T>(
      factory: (
        tui: unknown,
        theme: unknown,
        keybindings: unknown,
        done: (value: T) => void,
      ) => Component,
      options: { overlay: boolean },
    ) => Promise<T>;
  };
}

/** Sentinel row values for the board's two fixed action rows. */
export const ADD_ROW = "__add__";
export const SWITCH_ROW = "__switch__";

const ADD_LABEL = "+ Add rule";
const SWITCH_LABEL = "⇄ Switch ruleset";

const PICKER_MAX_VISIBLE = 10;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 40,
};

/** Board rows: one per rule (value = its index) plus the two fixed action rows. */
export function buildPermissionsRows(rules: readonly PermissionRule[]): SelectItem[] {
  return [
    ...rules.map((rule, i) => ({ value: String(i), label: describeRule(rule) })),
    { value: ADD_ROW, label: ADD_LABEL },
    { value: SWITCH_ROW, label: SWITCH_LABEL },
  ];
}

/** Switch-picker rows: one per ruleset, the active one marked with a `*`. */
export function buildRulesetSwitchRows(names: readonly string[], current: string): SelectItem[] {
  return names.map((name) => ({
    value: name,
    label: name === current ? `${name} *` : name,
  }));
}

/** `listTheme` is injected so tests can drive it without an initialized theme. */
export function createPermissionsPicker(
  items: SelectItem[],
  activeIndex: number,
  listTheme: SelectListTheme,
  done: (value: string | undefined) => void,
): SelectList {
  const list = new SelectList(items, PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  if (activeIndex >= 0) list.setSelectedIndex(activeIndex);
  list.onSelect = (item): void => {
    done(item.value);
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return list;
}

/** Show the board anchored like native `/model` (overlay:false); resolve the chosen value. */
async function pickPermissionsOverlay(
  c: CommandCtx,
  items: SelectItem[],
  activeIndex: number,
): Promise<string | undefined> {
  return c.ui.custom<string | undefined>(
    (_tui, _theme, _keybindings, done) =>
      boardWithSeparator(createPermissionsPicker(items, activeIndex, getSelectListTheme(), done)),
    { overlay: false },
  );
}

/** Human-readable one-line description of a rule (also the numbered menu label). */
export function describeRule(rule: PermissionRule): string {
  const parts = [rule.action, rule.tool ?? "*"];
  if (rule.command !== undefined) parts.push(`command:${rule.command}`);
  if (rule.path !== undefined) parts.push(`path:${rule.path}`);
  return parts.join(" ");
}

// ── /permissions centered board ──────────────────────────────────────────────

/** Legend for the permissions board — canonical `key action · … · q/esc close`. */
const PERMISSIONS_LEGEND = "↑↓ move · enter select · q/esc close";

/** The focused-row cursor (arrow is glyph-gate legal, unlike geometric shapes). */
const CURSOR = "→";

/** A rule split into the board's three columns — effect · tool · what it matches. */
export function ruleColumns(rule: PermissionRule): {
  effect: string;
  tool: string;
  match: string;
} {
  const match =
    rule.command !== undefined
      ? `command  ${rule.command}`
      : rule.path !== undefined
        ? `path  ${rule.path}`
        : "(any)";
  return { effect: rule.action, tool: rule.tool ?? "*", match };
}

/**
 * Mirrors `SelectList`'s own windowing so the board scrolls in step with
 * keyboard nav.
 */
export function ruleWindow(
  index: number,
  count: number,
  maxVisible: number,
): { start: number; end: number } {
  if (count <= 0) return { start: 0, end: 0 };
  const focus = Math.min(Math.max(index, 0), count - 1);
  const start = Math.max(
    0,
    Math.min(focus - Math.floor(maxVisible / 2), Math.max(0, count - maxVisible)),
  );
  return { start, end: Math.min(count, start + maxVisible) };
}

/**
 * A `SelectList` owns selection + keyboard nav; the table renders only the
 * visible window so a long ruleset scrolls. Every paint routes through the
 * bound `fg`, never a bare `theme.fg`.
 */
export function createPermissionsBoard(
  rules: readonly PermissionRule[],
  listTheme: SelectListTheme,
  fg: Fg,
  done: (value: string | undefined) => void,
): Component {
  const items = buildPermissionsRows(rules);
  const list = new SelectList(items, PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  list.onSelect = (item): void => {
    done(item.value);
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  // SelectList keeps its index private — mirror it out-of-band so the table
  // window and the row highlight track the true focus (items is stable, so
  // indexOf by reference is exact). Seeded at 0, the initial selection.
  let index = 0;
  list.onSelectionChange = (item): void => {
    const found = items.indexOf(item);
    if (found >= 0) index = found;
  };
  const ruleCount = rules.length;
  const cols = rules.map(ruleColumns);
  const effectW = Math.max(6, ...cols.map((c) => c.effect.length));
  const toolW = Math.min(20, Math.max(4, ...cols.map((c) => c.tool.length)));
  const actionLabels = [ADD_LABEL, SWITCH_LABEL];
  return {
    render(width: number): string[] {
      const lines: string[] = [];
      if (ruleCount === 0) {
        lines.push(fg("dim", "no rules yet — every matching action prompts; add one below"));
      } else {
        const { start, end } = ruleWindow(index, ruleCount, PICKER_MAX_VISIBLE);
        const columns: TableColumn[] = [
          { header: "", size: 2 },
          { header: span("dim", "effect"), size: effectW },
          { header: span("dim", "tool"), size: toolW },
          { header: span("dim", "match"), size: "grow" },
        ];
        const bodyRows: StyledText[][] = rules.slice(start, end).map((rule, offset) => {
          const globalIndex = start + offset;
          const selected = globalIndex === index;
          const c = ruleColumns(rule);
          const marker: StyledText = selected ? span("accent", CURSOR) : "";
          if (selected) {
            return [
              marker,
              span("accent", c.effect),
              span("accent", c.tool),
              span("accent", c.match),
            ];
          }
          const effect: StyledText = span(rule.action === "allow" ? "success" : "error", c.effect);
          return [marker, effect, c.tool, span("dim", c.match)];
        });
        lines.push(...table({ columns, rows: bodyRows, gap: 1, collapseBelow: 44 }, fg)(width));
        if (ruleCount > PICKER_MAX_VISIBLE) {
          lines.push(fg("dim", `rules ${start + 1}-${end} of ${ruleCount}`));
        }
      }
      lines.push("");
      actionLabels.forEach((label, k) => {
        const selected = index === ruleCount + k;
        lines.push(selected ? fg("accent", `${CURSOR} ${label}`) : `  ${label}`);
      });
      return lines;
    },
    handleInput(data: string): void {
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/** `mountBoard` falls back to the anchored mount on a host without overlay support. */
async function mountPermissionsBoard(
  ctx: ExtensionCommandContext,
  ruleset: string,
  rules: readonly PermissionRule[],
): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done) =>
      createPermissionsBoard(rules, getSelectListTheme(), boundTheme(ctx.ui.theme).fg, done),
    { height: "centered", title: `permissions: ${ruleset}`, legend: () => [PERMISSIONS_LEGEND] },
  );
}

/** Read-only fallback used when there is no interactive UI. */
function notifyRuleset(c: CommandCtx, ruleset: string): void {
  const rules = loadRuleset(ruleset);
  const lines = rules.map((rule, i) => `${i + 1}. ${describeRule(rule)}`);
  const body =
    `${approvalSummary(c.cwd, ruleset)}\n` +
    `ruleset "${ruleset}" (${rulesetPath(ruleset)})\n` +
    (lines.length > 0 ? lines.join("\n") : "(no rules — everything prompts)");
  c.ui.notify(body, "info");
}

async function editorLoop(ctx: ExtensionCommandContext, initial: string): Promise<void> {
  const c = ctx as unknown as CommandCtx;
  let ruleset = initial;
  for (;;) {
    const rules = loadRuleset(ruleset);
    const chosen = await mountPermissionsBoard(ctx, ruleset, rules);
    if (chosen === undefined) return;
    if (chosen === ADD_ROW) {
      await addRuleFlow(c, ruleset, rules);
      continue;
    }
    if (chosen === SWITCH_ROW) {
      ruleset = await switchRulesetFlow(c, ruleset);
      continue;
    }
    const index = Number(chosen);
    if (Number.isInteger(index) && index >= 0 && index < rules.length) {
      await editRuleFlow(c, ruleset, rules, index);
    }
  }
}

/** Toggle allow↔deny or remove a single rule. */
async function editRuleFlow(
  c: CommandCtx,
  ruleset: string,
  rules: readonly PermissionRule[],
  index: number,
): Promise<void> {
  const rule = rules[index];
  if (rule === undefined) return;
  const next: PermissionRule["action"] = rule.action === "allow" ? "deny" : "allow";
  const toggle = `Toggle → ${next}`;
  const remove = "Remove rule";
  const choice = await c.ui.select(`Rule ${index + 1}: ${describeRule(rule)}`, [
    toggle,
    remove,
    "Back",
  ]);
  if (choice === toggle) {
    const updated = [...rules];
    updated[index] = { ...rule, action: next };
    writeRuleset(ruleset, updated);
    c.ui.notify(`Rule ${index + 1} → ${next}.`, "info");
  } else if (choice === remove) {
    const updated = rules.filter((_, i) => i !== index);
    writeRuleset(ruleset, updated);
    c.ui.notify(`Removed rule ${index + 1}.`, "info");
  }
}

/** Build a new rule from a small select/input flow and append it. */
async function addRuleFlow(
  c: CommandCtx,
  ruleset: string,
  rules: readonly PermissionRule[],
): Promise<void> {
  const action = await c.ui.select("New rule — action?", ["allow", "deny"]);
  if (action !== "allow" && action !== "deny") return;
  const toolRaw = await c.ui.input("Tool to match (blank or * = any tool)", "bash");
  const tool = (toolRaw ?? "").trim();
  const kind = await c.ui.select("Match on?", ["command glob", "path glob", "tool only"]);
  if (kind === undefined) return;

  const rule: PermissionRule = { action };
  if (tool !== "" && tool !== "*") rule.tool = tool;
  if (kind === "command glob") {
    const glob = (await c.ui.input("Command glob (e.g. git push*)"))?.trim();
    if (glob === undefined || glob === "") return;
    rule.command = glob;
  } else if (kind === "path glob") {
    const glob = (await c.ui.input("Path glob (e.g. **/*.env)"))?.trim();
    if (glob === undefined || glob === "") return;
    rule.path = glob;
  }
  writeRuleset(ruleset, [...rules, rule]);
  c.ui.notify(`Added: ${describeRule(rule)}`, "info");
}

/**
 * Pick another ruleset file to view/edit; returns the chosen name (or current
 * on Esc). The active ruleset is marked in its row `label` (`name *`) via
 * `buildRulesetSwitchRows`.
 */
async function switchRulesetFlow(c: CommandCtx, current: string): Promise<string> {
  const names = listRulesets();
  const all = names.includes(current) ? names : [...names, current].toSorted();
  const activeIndex = all.indexOf(current);
  const chosen = await pickPermissionsOverlay(
    c,
    buildRulesetSwitchRows(all, current),
    Math.max(0, activeIndex),
  );
  return chosen ?? current;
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

export default function (pi: ExtensionAPI): void {
  registerPermissions(pi);
}

// Re-export the pure evaluator so tests can exercise it without a harness.
export { evaluate };
