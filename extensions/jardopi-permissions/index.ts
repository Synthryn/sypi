/**
 * jardopi-permissions — conditional command blocking.
 *
 * A `tool_call` gate that consults the active profile's ruleset via
 * core/perm-client: allow → pass, deny → block, ask → interactive prompt
 * (allow once / deny once / always-allow / always-deny, persisted per profile).
 * Bash commands are inspected *semantically* (guard.ts): chains are split,
 * wrappers unwrapped, and destructive intents flagged, so `bash -c "…"` or
 * `cd x && rm -rf /` cannot slip past a glob. Explicit rules are hard
 * (deny never prompts, allow allows); guard hits escalate the ask prompt.
 * Headless/subagent contexts deny-by-default. Secret files are NOT blocked
 * here — jardopi-redact masks them; permissions passes them through.
 * A `/permissions` command views and edits the active ruleset interactively;
 * `/fuckit on|off` is a session-scoped TOTAL bypass of the whole gate, its state
 * mirrored to a `jardopi.fuckit` session entry so the statusline can surface it.
 * Every project is auto-trusted (owner decision) via a `project_trust` handler.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ProjectTrustEventResult,
} from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import {
  activeProfile,
  boardWithSeparator,
  boundTheme,
  evaluate,
  listRulesets,
  loadRuleset,
  mountBoard,
  readProfile,
  rulesetFor,
  rulesetPath,
  span,
  stateDir,
  writeRuleset,
  type Fg,
  type PermissionDecision,
  type PermissionQuery,
  type PermissionRule,
  type StyledText,
} from "../../core/index.ts";
// Heavy tui component — type-only in the barrel (T-357); values deep-imported.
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
 * The live reply channel, present only inside a subagent child whose parent set
 * up a reply dir. `undefined` in a normal session, a plain headless
 * `pi -p`, or a subagent with no reply dir — with no channel and no UI there is
 * no human to answer, so an ask fails closed (deny).
 */
function autoChannel(): ReplyChannel | undefined {
  if (process.env["JARDOPI_SUBAGENT_CHANNEL"] !== "1") return undefined;
  const replyDir = process.env["JARDOPI_SUBAGENT_REPLY_DIR"];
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

/** Which ruleset is active for this cwd. */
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
 * Decide a bash command against the ruleset *semantically*: every normalized
 * segment (chain parts, unwrapped `bash -c` bodies, substitutions) is
 * evaluated. Any deny hit — raw or per segment — is a hard deny; a chained
 * command is only allowed when every segment matches an allow rule.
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
// Untrusted-content quarantine — prompt-injection / lethal-trifecta
// defense. Once a session ingests web/MCP content, the SPECIFIC high-risk
// egress actions are gated until the human re-arms; reads/edits/local commands
// stay untouched (a targeted exfil floor, not a session lockdown).
//
// KNOWN LIMITATION (accepted): a further `web` fetch is NOT gated post-taint.
// The `web` tool is the taint source itself, and blocking it wholesale would
// break ordinary multi-page research (read A → read B → …). So a fetch whose
// URL smuggles data is out of scope for this floor; the gated channels are the
// high-confidence ones (git push, network-egress binaries, inline-eval
// interpreters, external-send MCP tools). Revisit if per-URL analysis lands.
// ---------------------------------------------------------------------------

/** A tool_result whose content originated outside the trust boundary — a web
 *  fetch/search or any MCP server — taints the session. */
export function isUntrustedSource(tool: string): boolean {
  return tool === "web" || tool.startsWith("mcp__");
}

/** Bash binaries that transmit data off the machine (exfiltration vectors). */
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
 * The specific high-risk actions gated once a session is tainted: pushing to a
 * remote, any network-egress shell binary, and external-send MCP tools. Returns
 * a short human reason when the action is one of these, else `undefined`.
 * Chains and `bash -c "…"` wrappers are covered because `commands` is already
 * the normalized (flattened, unwrapped) command list.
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
    if (/^git push(\s|$)/.test(canonicalCommandText(cmd))) {
      return "git push (sends commits to a remote)";
    }
    const name = commandBase(cmd.argv[0]);
    if (EGRESS_BINARIES.has(name)) return `network egress via \`${name}\``;
    const evalFlags = INLINE_EVAL_INTERPRETERS.get(name);
    if (evalFlags !== undefined && cmd.argv.slice(1).some((arg) => evalFlags.has(arg))) {
      return `inline-script egress via \`${name}\``;
    }
  }
  return undefined;
}

/** Model-facing block text for a quarantined egress attempt — states the block
 *  is a deliberate exfil defense and points to the re-arm command, so the model
 *  routes to the human instead of retrying (mirrors the deny-message tone). */
export function quarantineReason(egress: string, source: string | undefined): string {
  const via = source === undefined ? "" : ` (via ${source})`;
  return (
    `Blocked by jardopi untrusted-content quarantine: this session ingested untrusted web/MCP content${via},` +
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
 * The global catastrophic floor: the FULL built-in guard set (empty config =
 * nothing disabled) over the normalized commands. Returns the model-facing block
 * reason when a disaster is present, else `undefined`. Shared by the `allow`
 * branch and the approval fast-path so both enforce the identical floor and can
 * never drift — auto-approve calls this before honoring any fast-path.
 */
function catastrophicFloorReason(commands: readonly SimpleCommand[]): string | undefined {
  const hits = runGuard(commands, {});
  if (hits.length === 0) return undefined;
  return `blocked by jardopi safety floor: ${hits.map((h) => h.reason).join("; ")}`;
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
 * Is every segment of a normalized command line a known-safe local command?
 * Fail-closed: a chain is safe only when EVERY segment's binary is on the
 * allowlist (git restricted to {@link GIT_SAFE_VERBS}); a runtime-produced
 * binary (`$(…)`) or any unrecognized binary makes the whole line unsafe → a
 * prompt. No segment ⇒ unsafe (nothing to vouch for).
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
 * May this `ask` be silently approved by the active posture / autoApprove globs?
 * Only the safe, ordinarily-approved majority qualifies:
 *   - an edit/write to a path INSIDE cwd — under `copilot`/`autopilot` any such
 *     path, under `suggest` only one matching a declared `autoApprove` glob;
 *   - under `autopilot` only, a local shell command whose every segment is on the
 *     {@link SAFE_LOCAL_COMMANDS} allowlist AND is not an egress form (fail-closed
 *     — egress/unknown binaries, and inline-eval `node -e`/`python -c`, prompt).
 * Returns `false` for every out-of-cwd path, every bash command below autopilot,
 * and every non-allowlisted command. It is NEVER consulted for a guard-flagged
 * ask (the caller gates on `hits.length === 0`), and the caller still runs the
 * catastrophic floor before honoring a `true` — so this can only widen approval
 * of the harmless majority, never lower the floor.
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
    `Denied by a learned jardopi rule: you have repeatedly denied ${describeQuery(query)}, so it is now` +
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

interface ToolCallEvent {
  toolName: string;
  input: Record<string, unknown>;
}

interface ToolResultEvent {
  toolName: string;
  isError?: boolean;
}

interface PromptUi {
  hasUI: boolean;
  ui: {
    select: (title: string, options: readonly string[]) => Promise<string | undefined>;
    notify: (message: string, level?: string) => void;
  };
}

/**
 * Conservative interactivity probe (fail closed): a ctx may prompt ONLY when it
 * affirmatively carries a usable UI — `hasUI === true` AND a callable
 * `ui.select`. Anything less (missing flag, absent `ui` object, non-function
 * `select`) is treated as non-interactive, so an uncertain context collapses an
 * ask to deny instead of crashing into — or silently faking — a prompt.
 */
export function canPrompt(ctx: unknown): boolean {
  if (typeof ctx !== "object" || ctx === null) return false;
  const c = ctx as { hasUI?: unknown; ui?: unknown };
  if (c.hasUI !== true) return false;
  const ui = c.ui;
  if (typeof ui !== "object" || ui === null) return false;
  return typeof (ui as { select?: unknown }).select === "function";
}

/** Session-entry channel other extensions (e.g. the statusline) read to
 * learn the /fuckit bypass state — L1 forbids importing this extension. */
const FUCKIT_ENTRY = "jardopi.fuckit";

interface FuckitEntry {
  bypass: boolean;
}

/** Session-entry channel exposing the quarantine state to observers (the
 * statusline can surface "TAINTED") — L1 forbids importing this extension. */
const TAINT_ENTRY = "jardopi.taint";

interface TaintEntry {
  tainted: boolean;
  source?: string;
}

/**
 * The two profile rulesets, seeded on session start (self-seeding, profiles-only
 * layout). JSONL, first match wins, unmatched → ask. Comment
 * lines are kept verbatim, so these are written raw rather than through
 * `writeRuleset`. Subagent/role rulesets are gone — subagents use `tools:`
 * allowlists now. The global catastrophic floor (see the `tool_call` handler)
 * protects both profiles regardless of what a ruleset allows.
 */
const SEED_RULESETS: Record<string, string[]> = {
  // Personal machine (DEFAULT): loose — a blanket allow. There are no
  // footgun-deny lines; the global catastrophic floor is what stops disasters.
  personal: [
    "# jardopi seed: personal profile — loose blanket allow (the global catastrophic floor still blocks disasters).",
    '{"action":"allow"}',
  ],
  // Work machine (STRICTEST): deny the job-danger commands as first-match-wins
  // deny globs — every history/tree-mutating git verb and every database CLI —
  // then allow everything else (reads, edits, other shell) with no prompt.
  work: [
    "# jardopi seed: work profile — deny job-danger git + database commands; allow everything else.",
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
 * rewrites or removes a file whose content is *byte-identical* to what an older
 * jardopi wrote. A file the user edited never matches, so it is always left
 * untouched. Old `work`/`personal` were the previous seeds; `readonly`/`git`/
 * `default` were role rulesets since retired; `work.guard.json` carried the
 * removed `enforceOnAllow` opt-in.
 */
const OLD_SEED_RULESETS: Record<string, string[]> = {
  readonly: [
    "# jardopi seed: read-only roles (search / analyst / planner). First match wins.",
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
    "# jardopi seed: default ruleset — deny catastrophic, ask for the rest",
    "# (the jardopi-permissions semantic guard layers on top).",
    '{"action":"deny","tool":"bash","command":"git push**--force**"}',
    '{"action":"deny","tool":"bash","command":"rm -rf /**"}',
  ],
  git: [
    "# jardopi seed: git-glue role — read + commit + plain push only. First match wins.",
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
    "# jardopi seed: personal profile — deny destructive footguns; ask for the rest.",
    '{"action":"deny","tool":"bash","command":"git push**--force**"}',
    '{"action":"deny","tool":"bash","command":"git push**--delete**"}',
    '{"action":"deny","tool":"bash","command":"git reset --hard**"}',
    '{"action":"deny","tool":"bash","command":"git clean -**f**"}',
    '{"action":"deny","tool":"bash","command":"rm -rf /**"}',
    '{"action":"deny","tool":"bash","command":"rm -rf ~**"}',
  ],
  work: [
    "# jardopi seed: work profile — trusted, no prompts; guard blocks destructive-to-remote git.",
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
 * One-time, no-clobber migration off the legacy seeds. Rewrites an untouched
 * old `personal`/`work` ruleset to its new seed and removes the retired role
 * rulesets and the stray `work.guard.json` — but ONLY when the file is still
 * byte-identical to a known old seed. Returns the notices for the caller to
 * surface.
 */
function reconcileOldSeeds(): string[] {
  const notices: string[] = [];
  for (const name of ["personal", "work"] as const) {
    const path = rulesetPath(name);
    const old = oldSeedBody(name);
    const next = SEED_RULESETS[name];
    if (old === undefined || next === undefined || !existsSync(path)) continue;
    // A byte-identical legacy seed is migrated to the current seed. Anything
    // else is NOT classified here — the sidecar reconcile in seedRulesets()
    // decides (known-old bundled version → adopt, genuine user edit → leave
    // silently, L3). Emitting a "left untouched" notice here would fire every
    // session for any post-legacy file (including one the reconcile then
    // adopts), so this branch stays silent.
    if (readFileSync(path, "utf8") === old) writeFileSync(path, seedBody(next));
  }
  for (const name of ["readonly", "default", "git"] as const) {
    const path = rulesetPath(name);
    const old = oldSeedBody(name);
    if (old === undefined || !existsSync(path)) continue;
    if (readFileSync(path, "utf8") === old) unlinkSync(path);
    else
      notices.push(
        `jardopi-permissions: kept your edited ${name}.jsonl (the ${name} role was retired).`,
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
 * install carrying no sidecar whose ruleset file hashes to one of these is
 * provably an OLD bundled seed the user never edited, so `seedRulesets()` adopts
 * the current bundle for it on the very first run — the security point is that
 * the work profile's git-checkout/reset/clean/restore denies (and
 * the DB denies) REACH machines seeded under an earlier version. Only `work` has
 * a recoverable prior version — the legacy seed (commit 2ba86f8), before
 * `git restore/branch/revert/worktree` and the NoSQL/keystore denies were added
 * in 287d95d; `personal` never changed, so it has none.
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
 * Migrate off the legacy seeds, then seed the profile rulesets and keep the
 * unedited ones in sync with the bundle (content reconcile, mirroring the
 * roster sidecar). A per-file `.seed-hashes.json` records the sha256 of
 * the bundled body each file was seeded from:
 *   - file absent           → seed it, record the bundled hash.
 *   - file == recorded hash → untouched since we seeded it; if the bundle has
 *     since changed, adopt it and re-record. (A user edit makes the hash differ,
 *     so it is left alone — L3: a user edit always wins.)
 *   - recorded == the EDITED sentinel → a user-edited file; never touched again.
 *   - no sidecar entry (a pre-existing install predating the sidecar) → if the
 *     file matches the current bundle or a KNOWN prior bundled version it is
 *     provably unedited, so adopt the current bundle; otherwise we ASSUME the
 *     owner's custom rules and mark the file EDITED — it is never auto-overwritten
 *     on this or any future run (a user's custom rules are never clobbered
 *     by a bundle update; the escape hatch is an explicit /profile reset or
 *     deleting the file, which re-seeds fresh).
 * Idempotent and safe on every `session_start`. Returns migration notices to log.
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
      // Unknown content on a pre-sidecar install — assume the owner's custom
      // rules and freeze the file so no future bundle update overwrites it.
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
  // /fuckit — session-scoped TOTAL bypass. Always starts off; the entry
  // write only exposes the state to other extensions (the statusline reads it).
  let bypass = false;

  const persistBypass = (): void => {
    pi.appendEntry(FUCKIT_ENTRY, { bypass } satisfies FuckitEntry);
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

  pi.on("tool_call", async (event, ctx) => {
    if (bypass) return undefined; // /fuckit: the whole gate stands down
    const typed = event as unknown as ToolCallEvent;
    const query = queryFromToolCall(typed.toolName, typed.input);

    // Secret files are redact's domain — never blocked here.
    if (query.path !== undefined && isSecretFile(query.path)) return undefined;

    const cwd = (ctx as { cwd: string }).cwd;
    const ruleset = activeRuleset(cwd);
    const rules = loadRuleset(ruleset);

    // Semantic path for bash commands; plain first-match for everything else.
    // The headless "ask" downgrade happens below so the block reason names the
    // real cause (no UI / dangerous command) rather than a phantom rule.
    const commands = query.command !== undefined ? normalize(query.command) : [];

    // Untrusted-content quarantine: once this session ingested web/MCP
    // content, the SPECIFIC high-risk egress actions (push, network send,
    // external MCP send) are gated until the human re-arms via `/permissions
    // rearm`. Sits above the ruleset so a blanket allow (personal profile)
    // cannot wave an exfil through; reads/edits/local commands fall straight
    // through to the normal decision below (no session lockdown).
    if (tainted) {
      const egress = highRiskEgress(query, commands);
      if (egress !== undefined) {
        return { block: true, reason: quarantineReason(egress, taintSource) };
      }
    }

    // Learned denies: an action the user has denied repeatedly is a
    // standing DENY here — fail-safe, ABOVE the ruleset and the approval
    // fast-path, so a learned rule can only ever make a decision MORE
    // restrictive (never an auto-approve). Bash goes through the same semantic
    // decideCommand so a chained/wrapped variant cannot slip past it.
    const learned = loadLearnedDenies(ruleset);
    if (learned.length > 0) {
      const learnedDecision =
        query.command !== undefined
          ? decideCommand(learned, query, commands).decision
          : evaluate(learned, query);
      if (learnedDecision === "deny") return { block: true, reason: learnedDenyReason(query) };
    }

    const { decision, denied } =
      query.command !== undefined
        ? decideCommand(rules, query, commands)
        : { decision: evaluate(rules, query) };

    if (decision === "allow") {
      // Global catastrophic floor: no ruleset — not even a blanket
      // allow — may wave a disaster through. The semantic guard runs on every
      // bash allow regardless of profile; a hit is a hard deny.
      if (query.command !== undefined) {
        const floor = catastrophicFloorReason(commands);
        if (floor !== undefined) return { block: true, reason: floor };
      }
      return undefined;
    }
    if (decision === "deny") {
      // Model-facing deny text. The old phrasing ("blocked by …") read as an
      // obstacle, so the model retried variants to route around it. This
      // states plainly that the block is a deliberate user policy and that
      // retrying/rephrasing/chaining is futile, redirecting to the user instead.
      const matched =
        denied !== undefined && denied !== query.command
          ? ` The blocked segment is \`${denied}\`.`
          : "";
      return {
        block: true,
        reason:
          `Denied by the user's "${ruleset}" permission policy: ${describeQuery(query)}.${matched}` +
          " This is a deliberate user rule, not an error — do NOT retry, rephrase, or attempt to" +
          " work around it (chained or scripted forms are also blocked). If the task requires this" +
          " command, tell the user and ask them to run it or change the policy.",
      };
    }

    // ask — the semantic guard escalates dangerous-but-not-hardcoded commands
    // with a clear reason; explicit rules above never reach this point.
    const hits = query.command !== undefined ? runGuard(commands, loadGuardConfig(ruleset)) : [];

    // Approval fast-path: the active posture + autoApprove globs collapse
    // the ordinarily-approved majority (in-cwd edits, and under autopilot local
    // non-egress commands). It is gated on a CLEAN ask-level guard (a flagged
    // command still prompts) AND runs the SAME catastrophic floor the allow
    // branch does — so the fast-path sits strictly BELOW the floor, below the
    // learned-deny + quarantine floors already applied above, and can never wave
    // a floor/egress/quarantined op through. Applies to UI and headless alike.
    if (hits.length === 0 && autoApproveAsk(readApprovalConfig(cwd), query, commands, cwd)) {
      const floor = query.command !== undefined ? catastrophicFloorReason(commands) : undefined;
      if (floor !== undefined) return { block: true, reason: floor };
      return undefined;
    }

    if (!canPrompt(ctx)) {
      const isSubagent = process.env["JARDOPI_SUBAGENT"] === "1";
      if (isSubagent && channel !== undefined) {
        // A live reply channel to the owner exists — ESCALATE the ask
        // rather than self-deciding. Pure reads with no guard hit stay cheap (no
        // round trip); everything else (writes, exec, guard hits) surfaces to the
        // owner. The channel FAILS CLOSED (deny) on timeout or a parse error.
        if (hits.length === 0 && isReadOnlyTool(query.tool)) return undefined;
        const ownerDecision = await channel.request(query);
        return ownerDecision === "allow" ? undefined : { block: true, reason: "denied by owner" };
      }
      // No human can answer this ask — a plain headless run, a subagent with
      // no live reply channel, or a ctx whose interactivity is uncertain. FAIL
      // CLOSED: collapse ask → deny, with the reason surfaced in the block
      // result so the run's output shows exactly why. (The old marker-only
      // fallback that collapsed a zero-hit subagent ask to allow is retired —
      // a `--tools` allowlist bounds which tools exist, not what they may do.)
      return { block: true, reason: headlessReason(isSubagent, hits) };
    }
    const prompt = ctx as unknown as PromptUi;
    // A read-only tool that trips no semantic guard never needs a prompt — this
    // is the interactive twin of the subagent read collapse above. Without it, a
    // ruleset that merely defaults to "ask" (empty, or resolved to a profile
    // whose ruleset is missing/unmapped) makes plain ls/find/grep/read prompt
    // every time. Explicit allow/deny already returned earlier, so this
    // only ever short-circuits an unmatched ask on a harmless read.
    if (hits.length === 0 && isReadOnlyTool(query.tool)) return undefined;
    const title =
      hits.length > 0
        ? ` DANGEROUS — ${hits.map((h) => h.reason).join("; ")}. Allow ${describeQuery(query)}?`
        : `Allow ${describeQuery(query)}?`;
    const choice = await prompt.ui.select(title, [
      "allow once",
      "deny once",
      "always allow",
      "always deny",
    ]);
    if (choice === "always allow") {
      persistRule(ruleset, ruleFor(query, "allow"));
      return undefined;
    }
    if (choice === "always deny") {
      persistRule(ruleset, ruleFor(query, "deny"));
      return { block: true, reason: "denied and remembered" };
    }
    if (choice === "allow once") return undefined;
    // "deny once" is an explicit human denial → feed denial-learns. A
    // repeated identical denial compiles into a standing learned deny so the gate
    // stops asking (fail-safe: it can only ever DENY). A cancel/dismiss (choice
    // === undefined) is NOT a denial and is not counted.
    if (choice === "deny once") {
      const { learned: justLearned } = recordDenial(ruleset, query);
      if (justLearned) {
        prompt.ui.notify(
          `jardopi remembered your repeated denial of ${describeQuery(query)} — it won't ask again under` +
            ` the "${ruleset}" policy (clear with /permissions forget).`,
          "info",
        );
        return { block: true, reason: learnedDenyReason(query) };
      }
    }
    return {
      block: true,
      reason: hits.length > 0 ? `denied: ${hits[0]?.reason ?? "dangerous command"}` : "denied",
    };
  });

  // Taint-track: web/MCP content entering context arms the quarantine.
  // Fires after the read already passed the gate, so the tainting read is never
  // blocked by itself; it only gates FUTURE high-risk egress. Content-bearing
  // (non-error) results only — a failed fetch adds no untrusted content.
  pi.on("tool_result", async (event, ctx) => {
    if (tainted) return undefined; // already armed — nothing to change
    const typed = event as unknown as ToolResultEvent;
    if (typed.isError === true || !isUntrustedSource(typed.toolName)) return undefined;
    tainted = true;
    taintSource = typed.toolName;
    persistTaint();
    const c = ctx as unknown as { hasUI?: boolean; ui?: { notify: PromptUi["ui"]["notify"] } };
    if (c.hasUI === true && c.ui !== undefined) {
      c.ui.notify(
        `jardopi quarantine armed: untrusted content ingested via ${typed.toolName}. High-risk` +
          " actions (git push, network egress, external MCP sends) are gated until `/permissions rearm`.",
        "info",
      );
    }
    return undefined;
  });

  pi.registerCommand("fuckit", {
    description: "TOTAL permission bypass for this session: /fuckit on|off (bare shows state)",
    handler: async (args, ctx): Promise<void> => {
      const c = ctx as unknown as CommandCtx;
      const arg = args.trim().toLowerCase();
      if (arg === "on" || arg === "off") {
        bypass = arg === "on";
        persistBypass();
        c.ui.notify(
          bypass
            ? '/fuckit ON — ALL permission gating (ruleset + semantic guard) is BYPASSED for this session. "/fuckit off" restores it.'
            : "/fuckit OFF — permission gating restored.",
          bypass ? "warning" : "info",
        );
        return;
      }
      if (arg !== "") {
        c.ui.notify(
          `usage: /fuckit [on|off] — bypass is currently ${bypass ? "ON" : "OFF"}`,
          "error",
        );
        return;
      }
      c.ui.notify(
        bypass
          ? "permission bypass is ON — everything is allowed (session-scoped; off by default next session)"
          : "permission bypass is OFF — normal gating. Enable with /fuckit on.",
        bypass ? "warning" : "info",
      );
    },
  });

  // /fuckit is strictly session-scoped: every new session starts gated. Write the
  // reset entry so a reloaded statusline reflects the false state immediately.
  // Seed the roster rulesets here too (idempotent self-seeding).
  pi.on("session_start", async (_event, ctx) => {
    // The session-scoped resets stay SYNCHRONOUS: the statusline reads the bypass
    // entry and the very first permission check reads the quarantine state, so
    // both must reflect a clean session on the first frame.
    bypass = false;
    persistBypass();
    // Quarantine is session-scoped too: a fresh session starts clean.
    tainted = false;
    taintSource = undefined;
    persistTaint();
    // Defer only the write-if-absent ruleset seeding a tick past first paint
    // (T-355): it is idempotent and only needs to be present before the first
    // permission check reads a ruleset, which cannot happen until the user acts
    // a tick later. Timing moves; semantics unchanged.
    setTimeout(() => {
      const notices = seedRulesets();
      if (notices.length > 0) {
        const c = ctx as unknown as CommandCtx;
        for (const notice of notices) c.ui.notify(notice, "info");
      }
    }, 0);
  });

  // Auto-trust every project (owner decision): this is a personal setup —
  // if the owner opens a dangerous repo on their own accord, that is on them. No
  // `remember` → nothing written to trust.json. First non-undecided handler wins.
  pi.on("project_trust", async (): Promise<ProjectTrustEventResult> => ({ trusted: "yes" }));

  pi.registerCommand("permissions", {
    description:
      "View/edit the active permission ruleset; `/permissions rearm` clears the untrusted-content quarantine, `/permissions forget` clears learned denies",
    handler: async (args, ctx) => {
      const c = ctx as unknown as CommandCtx;
      const sub = args.trim().toLowerCase();
      // `/permissions rearm` — the human re-arm for the quarantine: clear
      // the taint so high-risk egress is allowed again this session.
      if (sub === "rearm") {
        if (tainted) {
          tainted = false;
          taintSource = undefined;
          persistTaint();
          c.ui.notify(
            "Untrusted-content quarantine cleared — high-risk actions re-enabled for this session.",
            "info",
          );
        } else {
          c.ui.notify("No active quarantine — nothing to re-arm.", "info");
        }
        return;
      }
      const ruleset = activeRuleset(c.cwd);
      // `/permissions forget` — the escape hatch for denial-learns: drop
      // every learned deny for the active ruleset so a wrongly-learned action is
      // asked again. Deny-only state, so clearing it can only RELAX, never widen.
      if (sub === "forget") {
        const cleared = clearLearned(ruleset);
        c.ui.notify(
          cleared > 0
            ? `Cleared ${cleared} learned deny rule${cleared === 1 ? "" : "s"} from the "${ruleset}" policy.`
            : `No learned deny rules to clear for the "${ruleset}" policy.`,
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

/**
 * Fail-closed deny reason for an ask no human can answer: names the
 * non-interactive context (headless vs channel-less subagent) and the danger
 * when the guard flagged one, so the run's output shows why it was denied.
 */
function headlessReason(isSubagent: boolean, hits: readonly GuardHit[]): string {
  const context = isSubagent
    ? "subagent with no owner reply channel — ask fails closed"
    : "no interactive UI to confirm — ask fails closed";
  const danger = hits[0];
  if (danger === undefined) {
    return (
      `denied (${context}). This action needs human approval: re-run interactively,` +
      " or have the user add an explicit allow rule to the active ruleset."
    );
  }
  return `denied (${context}): dangerous command — ${danger.reason} [${danger.id}]`;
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

/**
 * Wire a `SelectList` overlay (Convention A): `activeIndex` preselected,
 * `onSelect` resolves the chosen value, `onCancel` (Esc) resolves undefined.
 * `listTheme` is injected so tests can drive it without an initialized theme
 * (mirrors jardopi-profile's `createProfilePicker`).
 */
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
 * The visible rule window for a `count`-row list focused at `index`, centered on
 * the focus and clamped so the last page stays full — mirrors `SelectList`'s own
 * windowing so the board scrolls in step with keyboard nav. When the focus is on
 * an action row past the rules (`index >= count`), the window pins to the last
 * page of rules.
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
 * The `/permissions` editor as a centered board: the ruleset laid out as
 * a real three-column table — effect · tool · match — far clearer than the old
 * cramped `allow bash command:git push` one-liners, with allow/deny colour-coded
 * and the focused rule accent-highlighted. A `SelectList` (rules + the two fixed
 * action rows) owns selection + keyboard nav; the table renders only the visible
 * window so a long ruleset scrolls. Enter resolves the focused row's value (rule
 * index / `__add__` / `__switch__`); Esc resolves undefined. Every paint routes
 * through the bound `fg` — never a bare `theme.fg`.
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

/**
 * Mount the permissions board centered and resolve the chosen row value.
 * `boundTheme(ctx.ui.theme).fg` is captured in the mount factory where the live
 * theme is available; `mountBoard` falls back to the anchored mount on a host
 * without overlay support.
 */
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

/**
 * Interactive view/edit loop over one ruleset — a Convention-A board:
 * an anchored `SelectList` of rule rows plus the two fixed action rows. Enter
 * on a rule row drills into its edit sub-flow; the action rows run add/switch;
 * Esc (`chosen === undefined`) closes the board. Same control flow as the old
 * `ctx.ui.select` menu loop — only the picker mechanics changed.
 */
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
 * `buildRulesetSwitchRows`, not the old ` (current)` string-suffix hack.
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
