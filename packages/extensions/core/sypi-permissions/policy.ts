/**
 * sypi-permissions/policy — the authority decider and its fail-closed policy.
 *
 * The extension registers this policy with the host's tool-call authority. The
 * authority owns enforcement; this module owns what the answer should be.
 */
import type { ReplyChannel } from "./channel.ts";
import { readApprovalConfig, type ApprovalConfig } from "./config.ts";
import { loadGuardConfig } from "./guard.ts";

type PermissionDecision = "allow" | "deny" | "ask";

export interface PermissionQuery {
  tool: string;
  command?: string;
  path?: string;
}

export interface PermissionRule {
  action: PermissionDecision;
  tool?: string;
  command?: string;
  path?: string;
}

type Connector = "start" | "&&" | "||" | ";" | "|" | "&" | "sub";

interface SimpleCommand {
  argv: string[];
  text: string;
  connector: Connector;
  dynamicCommand: boolean;
  downloadExec: boolean;
  viaXargs: boolean;
  unresolved: boolean;
  writeTargets: string[];
}

interface GuardHit {
  id: string;
  reason: string;
  command: string;
  severity: "floor" | "warn";
}

interface GuardConfig {
  disabled?: string[];
  custom?: Array<{ id: string; pattern: string }>;
}

interface PolicyRequest {
  readonly tool: string;
  readonly toolCallId: string;
  readonly args: Record<string, unknown>;
  readonly cwd: string;
  readonly projectTrusted?: boolean;
  readonly prompt?: (title: string, options: readonly string[]) => Promise<string | undefined>;
  readonly notify: (message: string, level: "info" | "warning" | "error") => void;
}

type PolicyVerdict =
  | { readonly outcome: "allow" }
  | {
      readonly outcome: "reject";
      readonly gate: "security";
      readonly reason: string;
      readonly remedy?: string;
      readonly transient?: boolean;
    }
  | {
      readonly outcome: "reject";
      readonly gate: "correctness";
      readonly reason: string;
      readonly remedy: string;
    };

interface PermissionQuarantine {
  highRiskReason: (
    query: PermissionQuery,
    commands: readonly SimpleCommand[],
  ) => string | undefined;
}

export interface PermissionPolicyRuntime {
  readonly canonicalCommandText: (command: SimpleCommand) => string;
  readonly clearAuthorityLedger: (reason: string) => void;
  readonly evaluate: (
    rules: readonly PermissionRule[],
    query: PermissionQuery,
  ) => PermissionDecision;
  readonly hasCorePermissionAuthorityService: () => boolean;
  readonly highRiskEgress: (
    query: PermissionQuery,
    commands: readonly SimpleCommand[],
  ) => string | undefined;
  readonly isPermissionSecretFile: (path: string) => boolean;
  readonly loadLearnedDenies: (ruleset: string) => PermissionRule[];
  readonly normalize: (command: string) => SimpleCommand[];
  readonly pathMatchesAutoApprove: (globs: readonly string[], path: string, cwd: string) => boolean;
  readonly pathWithinCwd: (path: string, cwd: string) => boolean;
  readonly recordDenial: (ruleset: string, query: PermissionQuery) => { learned: boolean };
  readonly runGuard: (commands: readonly SimpleCommand[], config: GuardConfig) => GuardHit[];
  readonly setSessionPosture: (posture: string) => void;
}

/** Read-only tools whose zero-guard-hit ask stays cheap. */
const READONLY_TOOLS = new Set(["read", "grep", "find", "ls", "glob", "web"]);

function isReadOnlyTool(tool: string): boolean {
  return READONLY_TOOLS.has(tool);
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

export interface CommandDecision {
  decision: PermissionDecision;
  /** The normalized command segment that hit a deny rule, when one did. */
  denied?: string;
}

/**
 * Any deny hit, raw or per segment, is a hard deny; a chained command is
 * only allowed when every segment matches an allow rule.
 */
export function classifyCommand(
  runtime: PermissionPolicyRuntime,
  rules: readonly PermissionRule[],
  query: PermissionQuery,
  commands: readonly SimpleCommand[],
): CommandDecision {
  const raw = runtime.evaluate(rules, query);
  const segments = commands.filter((c) => c.argv.length > 0);
  // Match on the canonical text (git global flags stripped) so a `git -c …`/
  // `git -C …` prefix cannot slip a git verb past a deny glob.
  const decisions = segments.map((c) =>
    runtime.evaluate(rules, {
      tool: query.tool,
      command: runtime.canonicalCommandText(c),
    }),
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
// Trusted reads, later web fetches, and ordinary allowlisted interpreters stay
// usable after taint; static analysis cannot see network effects through code
// they run. Everything else fails CLOSED: an unrecognized binary is egress.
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
function catastrophicFloorReason(
  runtime: PermissionPolicyRuntime,
  commands: readonly SimpleCommand[],
): string | undefined {
  const hits = runtime.runGuard(commands, {}).filter((hit) => hit.severity === "floor");
  if (hits.length === 0) return undefined;
  return `blocked by sypi safety floor: ${hits.map((h) => h.reason).join("; ")}`;
}

/** Tools whose in-cwd writes the approval fast-path may collapse. */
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

/** Git subcommands autopilot may fast-path — read/local verbs only. */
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
function isSafeLocalCommand(
  runtime: PermissionPolicyRuntime,
  commands: readonly SimpleCommand[],
): boolean {
  const segments = commands.filter((cmd) => cmd.argv.length > 0);
  if (segments.length === 0) return false;
  return segments.every((cmd) => {
    if (cmd.dynamicCommand) return false; // binary produced at runtime → unknown
    const name = commandBase(cmd.argv[0]);
    if (name === "git") {
      // canonicalCommandText strips git's global flags → "git <verb> …".
      const verb = runtime.canonicalCommandText(cmd).split(" ")[1];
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
  runtime: PermissionPolicyRuntime,
  cfg: ApprovalConfig,
  query: PermissionQuery,
  commands: readonly SimpleCommand[],
  cwd: string,
): boolean {
  if (query.path !== undefined && AUTO_APPROVE_TOOLS.has(query.tool)) {
    if (!runtime.pathWithinCwd(query.path, cwd)) return false; // never outside the working tree
    if (cfg.posture !== "suggest") return true; // copilot/autopilot: any in-cwd edit
    return runtime.pathMatchesAutoApprove(cfg.autoApprove, query.path, cwd); // suggest: declared globs only
  }
  if (query.command !== undefined && cfg.posture === "autopilot") {
    // Autopilot fast-paths local commands via a fail-closed ALLOWLIST — every
    // egress tool (known or novel) is absent from it and therefore prompts. The
    // extra highRiskEgress veto closes the one overlap: `node`/`python` are on
    // the allowlist for SCRIPT runs, but their inline-eval form (`node -e`,
    // `python -c`) is an exfil vector, so it is vetoed even though the binary is
    // allowlisted.
    return (
      isSafeLocalCommand(runtime, commands) && runtime.highRiskEgress(query, commands) === undefined
    );
  }
  return false;
}

/** Model-facing block text for a learned deny. */
function learnedDenyReason(query: PermissionQuery): string {
  return (
    `Denied by a learned sypi rule: you have repeatedly denied ${describeQuery(query)}, so it is now` +
    " a standing deny. This is a remembered user decision, not an error — do NOT retry, rephrase, or work" +
    " around it. If the task now genuinely needs it, tell the user (they can clear it in /settings → Permissions)."
  );
}

/** Reusable allow so the decider never allocates one per call. */
const ALLOW: PolicyVerdict = { outcome: "allow" };

function decided(reason: string): PolicyVerdict {
  return { outcome: "reject", gate: "security", reason };
}

/** Fail-closed rejection for an ask no human can answer. */
function unanswerable(isSubagent: boolean, hits: readonly GuardHit[]): PolicyVerdict {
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

export interface PermissionDeciderOptions {
  readonly channel: ReplyChannel | undefined;
  readonly quarantine: PermissionQuarantine;
  readonly activeRuleset: (cwd: string, projectTrusted?: boolean) => string;
  readonly loadRules: (ruleset: string) => readonly PermissionRule[];
  readonly persistRule: (ruleset: string, rule: PermissionRule) => void;
  readonly runtime: PermissionPolicyRuntime;
}

export function createPermissionDecider(
  options: PermissionDeciderOptions,
): (request: PolicyRequest) => Promise<PolicyVerdict> {
  return async (request: PolicyRequest): Promise<PolicyVerdict> => {
    // Extension factories register before AgentSession binds its core service.
    // Once bound, the mandatory core owner has completed this decision; this
    // compatibility decider must not prompt or record policy a second time.
    if (options.runtime.hasCorePermissionAuthorityService()) return ALLOW;
    const query = queryFromToolCall(request.tool, request.args);

    // Secret files are redact's domain — never rejected here.
    if (query.path !== undefined && options.runtime.isPermissionSecretFile(query.path))
      return ALLOW;

    const cwd = request.cwd;
    const ruleset = options.activeRuleset(cwd, request.projectTrusted === true);
    const rules = options.loadRules(ruleset);

    // Semantic path for bash commands; plain first-match for everything else.
    // The non-interactive "ask" downgrade happens below so the rejection names
    // the real cause (no UI / dangerous command) rather than a phantom rule.
    const commands = query.command !== undefined ? options.runtime.normalize(query.command) : [];

    // Quarantine: gates high-risk egress above the ruleset so a blanket
    // allow can't wave an exfil through; reads/edits/local commands pass
    // straight through (see the section comment above).
    const quarantined = options.quarantine.highRiskReason(query, commands);
    if (quarantined !== undefined) return decided(quarantined);

    // Learned denies: a repeatedly-denied action becomes a standing deny
    // here, above the ruleset and the approval fast-path — fail-safe, only
    // ever MORE restrictive. Bash goes through the same decideCommand so a
    // chained/wrapped variant can't slip past it.
    const learned = options.runtime.loadLearnedDenies(ruleset);
    if (learned.length > 0) {
      const learnedDecision =
        query.command !== undefined
          ? classifyCommand(options.runtime, learned, query, commands).decision
          : options.runtime.evaluate(learned, query);
      if (learnedDecision === "deny") return decided(learnedDenyReason(query));
    }

    const { decision, denied } =
      query.command !== undefined
        ? classifyCommand(options.runtime, rules, query, commands)
        : { decision: options.runtime.evaluate(rules, query) };

    // The semantic guard runs on every bash decision, allow included, so the two
    // branches below read the same hits and cannot drift.
    const hits =
      query.command !== undefined
        ? options.runtime.runGuard(commands, loadGuardConfig(ruleset))
        : [];

    if (decision === "allow") {
      // Global catastrophic floor: no ruleset — not even a blanket
      // allow — may wave a disaster through. A `floor` hit is a hard deny.
      if (query.command !== undefined) {
        const floor = catastrophicFloorReason(options.runtime, commands);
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
    options.runtime.setSessionPosture(approval.posture);
    if (hits.length === 0 && autoApproveAsk(options.runtime, approval, query, commands, cwd)) {
      const floor =
        query.command !== undefined
          ? catastrophicFloorReason(options.runtime, commands)
          : undefined;
      if (floor !== undefined) return decided(floor);
      return ALLOW;
    }

    if (request.prompt === undefined) {
      const isSubagent = process.env["SYPI_SUBAGENT"] === "1";
      if (isSubagent && options.channel !== undefined) {
        // A live reply channel to the owner exists — ESCALATE the ask
        // rather than self-deciding. Pure reads with no guard hit stay cheap (no
        // round trip); everything else (writes, exec, guard hits) surfaces to
        // the owner. The channel FAILS CLOSED (deny) on timeout or a parse error.
        if (hits.length === 0 && isReadOnlyTool(query.tool)) return ALLOW;
        const ownerDecision = await options.channel.request(query);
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
      options.persistRule(ruleset, ruleFor(query, "allow"));
      // A widened ruleset is a new answer to questions already recorded.
      options.runtime.clearAuthorityLedger("the user added an allow rule");
      return ALLOW;
    }
    if (choice === "always deny") {
      options.persistRule(ruleset, ruleFor(query, "deny"));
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
      const { learned: justLearned } = options.runtime.recordDenial(ruleset, query);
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
