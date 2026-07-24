/**
 * jardopi-subagents — background subagents.
 *
 * ONE `agent` tool (op: spawn|list|status) + a `/agents` keybind picker
 * — Enter "becomes" the hovered agent (the main session adopts its
 * model + effort + system-prompt persona + tool allowlist; default
 * `general`, surfaced in the
 * statusline via the `jardopi.subagents.active` entry), `b` spawns it as a
 * background worktree child, `e` opens the hovered agent's editor directly, esc
 * closes. Each spawn
 * runs a subagent as a background child process in an isolated git worktree
 * (parallel edits never collide), tracked by a manager that drives a footer pill
 * (` N` running, `` needs approval) via ctx.ui.setStatus. Subagents inherit
 * the base caveman-ultra prompt (L4); their def's `tools` allow-list is enforced
 * on the child via Pi's `--tools` flag, and its `spawns` name-allowlist is
 * surfaced into the child's prompt. All state lives under `~/.pi/agent/jardopi/`
 * (L3). Every side effect is injected, so the lifecycle is tested without real
 * processes; the real launch/fork paths are exercised at runtime.
 */
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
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
  CAVEMAN_ULTRA,
  clampLines,
  DEFAULT_PROFILE,
  genericToolCard,
  type LineBuilder,
  listProfiles,
  mountBoard,
  projectDir,
  rule,
  stateDir,
  strArg,
  toolCardRenderers,
} from "../../core/index.ts";
import {
  type ChildControl,
  type ChildMessage,
  describeQuery,
  parseChildControl,
  type PermDecision,
  type PermQuery,
} from "./channel.ts";
import { runForm } from "../../core/tui/form.ts";
import { HANDOFF_INSTRUCTION, renderHandoff } from "./handoff.ts";
import { autoQuestionChannel, type QuestionChannel } from "./question.ts";
import {
  type AgentDef,
  type AgentDefDiagnostic,
  BUILTIN_TOOL_NAMES,
  lintAgentDef,
  loadAgentDefsFromDirs,
  PRIOR_ROSTER_FILE_HASHES,
  projectAgentsDir,
  RENAMED_ROLE_SEEDS,
  repoAgentsDir,
  resolveTools,
  rosterDir,
} from "./agentdefs.ts";
import {
  type CooldownRegistry,
  createCooldownRegistry,
  createQuirkRegistry,
  isExhaustionSignal,
  readAuthMap,
} from "./auth.ts";
import { CARD_ENTRY, type CardEmitter, renderCard, validateCard } from "./cards.ts";
import { createDrilldown, extractAssistantText, extractTailLines } from "./drilldown.ts";
import {
  type AgentHandle,
  AgentManager,
  type AgentRecord,
  type MergeResult,
  renderPill,
} from "./manager.ts";
import {
  activeRouting,
  confirmModel,
  DEFAULT_WIDGET_PREFS,
  isModelConfirmed,
  isRoleId,
  readWidgetPrefs,
  requiresCostConfirmation,
  resolveRoleOverrides,
  resolveSpawnDef,
  ROLE_IDS,
  rosterAgentDefs,
  type WidgetPrefs,
} from "./roster.ts";
import {
  editRole,
  rosterTableText,
  type ToolsEditor,
  type ToolsPickResult,
  type ToolsPickScope,
} from "./ui.ts";
import { closeTicket, collisionReport, renderCollisionReport } from "./tasks.ts";
import { registerUltracode } from "./ultracode.ts";
import { type ChildAccount, parseUsageLine, UsageAccountant, type UsageReporter } from "./usage.ts";
import {
  type AgentSettingsInput,
  agentSettingsSummary,
  type AgentSource,
  type Fg,
  hasActive,
  hasRecentFinished,
  renderAgentSettings,
  renderWidget,
} from "./widget.ts";

/**
 * The live-UI seams a manager needs to service a child's channel, built
 * in `registerSubagents` where the current session ctx lives and passed down into
 * the manager. Absent in lifecycle tests that don't drive the channel.
 */
export interface SubagentControlHooks {
  /** Escalate a child's permission ask to the owner; resolves to the decision. */
  onPermissionRequest: (record: AgentRecord, query: PermQuery) => Promise<PermDecision>;
  /** Deliver a general child→parent message; blocking kinds return the answer. */
  onMessage: (record: AgentRecord, message: ChildMessage) => Promise<string | void>;
  /** A child finished — its `wait` resolved with the captured outcome. Drives the
   *  done/failed lifecycle card; absent in wirings without cards. */
  onFinish?: (record: AgentRecord, outcome: ChildOutcome) => void;
}

/** What a finished child's `wait` resolves with (result + tokens). */
export interface ChildOutcome {
  ok: boolean;
  /** Captured final assistant text (bounded). */
  result?: string;
  /** Tokens the child consumed (input + output), when its stream was observed. */
  tokens?: number;
}

/** `AgentHandle` whose `wait` carries the richer outcome above. */
export interface ChildHandle extends AgentHandle {
  wait: Promise<ChildOutcome>;
}

export interface SubagentWiring {
  loadDefs: (cwd: string) => Map<string, AgentDef>;
  /**
   * Build a manager for `cwd`. `onPill` writes the footer pill via the LIVE ctx;
   * `report` is the shared usage accountant the child launch feeds token deltas
   * into; `hooks` are the live-UI channel seams. Fakes may take
   * fewer params — TS allows the narrower shape.
   */
  managerFor: (
    cwd: string,
    onPill: (text: string | undefined) => void,
    report: UsageReporter,
    hooks?: SubagentControlHooks,
  ) => AgentManager;
  /** Spawn-time model resolution (auth walk + reviewer rule); string = error. */
  resolveDef?: (def: AgentDef, ctx: ExtensionContext) => AgentDef | string;
  /** Malformed user/project `.md` defs, reported as startup diagnostics. */
  diagnostics?: (cwd: string) => AgentDefDiagnostic[];
  /**
   * "Become" an agent (the `/agents` Enter action): apply its model + effort to
   * the LIVE session via `pi.setModel` / `pi.setThinkingLevel`. The active-agent
   * entry + the per-turn system-prompt injection are wiring-agnostic
   * (`appendEntry` / `before_agent_start`), so this seam covers only the
   * model/effort application that needs the live `pi` + `ctx.modelRegistry`.
   * Returns a short human-readable note of what was applied. Absent in
   * lifecycle tests that don't drive the model surface.
   */
  applyPersona?: (pi: ExtensionAPI, def: AgentDef, ctx: ExtensionContext) => Promise<string>;
  /**
   * Child-side ambiguity-escalation channel: present only inside a
   * subagent whose parent set up a reply dir, so `op:ask` routes a clarifying
   * question UP the child↔parent channel instead of guessing. Absent ⇒ no parent to
   * ask, and `op:ask` fails closed. Injected in tests; production auto-detects it
   * from the channel env markers (`autoQuestionChannel`).
   */
  askChannel?: QuestionChannel;
}

function gitRunner(args: readonly string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd }, (error) => (error ? reject(error) : resolve()));
  });
}

/** `gitRunner` that captures stdout — used for the merge diff. */
function gitOut(args: readonly string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });
}

/** Short random suffix so an isolated worktree dir never collides with the
 *  `agent-N` from another session. */
function worktreeToken(): string {
  return randomBytes(4).toString("hex");
}

/** True when a git path has a `node_modules` path segment (the symlink itself,
 *  a nested `pkg/node_modules`, or a file staged under one) — segment-exact so a
 *  name like `about-node_modules/` never false-matches. */
function isNodeModulesPath(path: string): boolean {
  return path.split("/").includes("node_modules");
}

/**
 * Unstage any `node_modules` entry from the worktree index before the merge
 * patch is captured: `git add -A` stages the symlink a child creates to run
 * its tooling, and applying that patch would clobber the real node_modules.
 */
async function stripStagedNodeModules(worktree: string): Promise<void> {
  let staged: string;
  try {
    staged = await gitOut(["diff", "--cached", "--name-only"], worktree);
  } catch {
    return;
  }
  const paths = staged
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && isNodeModulesPath(line));
  if (paths.length === 0) return;
  try {
    await gitRunner(["reset", "-q", "--", ...paths], worktree);
  } catch {
    // Couldn't unstage — the merge proceeds with the original index.
  }
}

/**
 * Merge an isolated agent's worktree edits into the working tree: stage
 * everything, capture the full patch vs its base commit, and `git apply` it
 * onto `repoRoot`. Atomic — any conflict changes nothing and the worktree is kept.
 */
export async function mergeWorktreeReal(
  record: AgentRecord,
  repoRoot: string,
): Promise<MergeResult> {
  try {
    await gitRunner(["add", "-A"], record.worktree);
    // a worktree child symlinks node_modules to reuse the main tree's
    // deps; `git add -A` stages that symlink (gitignore's `node_modules/` never
    // matches a symlink). Unstage it before the diff so the merge can't clobber
    // the working tree's real node_modules.
    await stripStagedNodeModules(record.worktree);
    const patch = await gitOut(["diff", "--cached", "--binary"], record.worktree);
    // Empty patch = the agent changed nothing; flag it so the tool message can
    // say so instead of claiming a merge happened.
    if (patch.trim() === "") return { ok: true, noop: true };
    const patchFile = join(stateDir("subagents"), `merge-${record.id}-${worktreeToken()}.patch`);
    writeFileSync(patchFile, patch);
    try {
      await gitRunner(["apply", "--whitespace=nowarn", patchFile], repoRoot);
    } finally {
      try {
        unlinkSync(patchFile);
      } catch {
        // The temp patch is already gone — nothing to clean.
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "merge conflict — resolve in the worktree, or prune to discard" };
  }
}

/** Remove an isolated agent's worktree, then prune stale refs (best-effort). */
export async function pruneWorktreeReal(record: AgentRecord, repoRoot: string): Promise<void> {
  try {
    await gitRunner(["worktree", "remove", "--force", record.worktree], repoRoot);
  } catch {
    // Dir busy/gone — fall through to `prune`, which reclaims the admin entry.
  }
  try {
    await gitRunner(["worktree", "prune"], repoRoot);
  } catch {
    // Best-effort.
  }
}

/**
 * The read-only surface a def gets when its `.md` declares no `tools:` line —
 * allowlist-only means nothing ever inherits Pi's full toolset.
 */
export const DEFAULT_CHILD_TOOLS: readonly string[] = ["read", "grep", "find", "ls"];

/**
 * A def's effective tool allowlist — shared by `childArgs` and the live
 * "become" restriction so they can never diverge. `agent` is stripped unless
 * `delegate: true`; an empty result falls back to `DEFAULT_CHILD_TOOLS`.
 */
export function allowedToolsFor(def: AgentDef, profile?: string): string[] {
  const resolved = resolveTools(def.tools, profile);
  const declared = resolved !== undefined && resolved.length > 0 ? resolved : DEFAULT_CHILD_TOOLS;
  const allowed = def.delegate === true ? declared : declared.filter((tool) => tool !== "agent");
  return [...(allowed.length > 0 ? allowed : DEFAULT_CHILD_TOOLS)];
}

/**
 * The known-tool set for the roster doctor: the live registry unioned with
 * Pi's builtins. Undefined when the live list is unreadable — the caller
 * then skips the tool-existence check rather than false-positive.
 */
function knownToolSet(pi: ExtensionAPI): ReadonlySet<string> | undefined {
  let names: string[];
  try {
    const live = pi.getAllTools();
    if (!Array.isArray(live) || live.length === 0) return undefined;
    names = live.map((tool) => tool.name);
  } catch {
    return undefined;
  }
  return new Set<string>([...BUILTIN_TOOL_NAMES, ...names]);
}

/**
 * CLI argv carrying model + effort + tool allowlist to the child. `--tools`
 * is always passed as the child's entire tool surface — a real allowlist
 * enforced by Pi, not cosmetic; there's no `--exclude-tools` denylist axis.
 */
export function childArgs(def: AgentDef, profile?: string): string[] {
  const args: string[] = [];
  if (def.model !== undefined) args.push("--model", def.model);
  if (def.effort !== undefined) args.push("--thinking", def.effort);
  args.push("--tools", allowedToolsFor(def, profile).join(","));
  return args;
}

/**
 * The child process environment: parent env plus subagent markers.
 * `JARDOPI_SUBAGENT` lets jardopi-permissions fail an unanswerable ask
 * closed; the channel markers wire the ask-escalation reply dir.
 */
export function childEnv(
  baseEnv: NodeJS.ProcessEnv,
  def: AgentDef,
  replyDir: string,
): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    JARDOPI_SUBAGENT: "1",
    JARDOPI_SUBAGENT_CHANNEL: "1",
    JARDOPI_SUBAGENT_REPLY_DIR: replyDir,
    ...(def.model !== undefined ? { JARDOPI_AGENT_MODEL: def.model } : {}),
    ...(def.effort !== undefined ? { JARDOPI_AGENT_EFFORT: def.effort } : {}),
  };
}

/**
 * The child's initial system-prompt block: caveman-ultra + the def's own
 * prompt + an authoritative tool-surface declaration, since other loaded
 * extensions may offer tools outside a restricted child's actual allowlist.
 */
export function buildChildPrompt(
  def: AgentDef,
  profile?: string,
  defs?: ReadonlyMap<string, AgentDef>,
): string {
  const tools = allowedToolsFor(def, profile);
  const parts = [
    `${CAVEMAN_ULTRA}\n\n${def.prompt}`.trim(),
    `AVAILABLE TOOLS — your tools are exactly: ${tools.join(", ")}. This list is ` +
      `authoritative: never call a tool outside it, and ignore any workspace or context ` +
      `note that offers other tools (they are not available to you here).`,
    HANDOFF_INSTRUCTION,
  ];
  if (def.spawns !== undefined && def.spawns.length > 0) {
    // each spawnable agent as a `name — description` catalog row, so the
    // child routes by fit instead of guessing from bare names.
    const rows = def.spawns.map((name) => catalogLine(name, defs?.get(name)));
    parts.push(
      `DELEGATION: via the agent tool you may spawn ONLY these agents (route by fit):\n` +
        `${rows.join("\n")}\nDo not spawn any other agent.`,
    );
  }
  // ask-never-assume: only agents that actually hold the `agent` tool can
  // reach op:ask, so teach the rule only to them — a leaf child with no `agent`
  // tool would just chase a tool it cannot call.
  if (tools.includes("agent")) {
    parts.push(
      "AMBIGUITY: on a genuinely ambiguous fork — the task underspecifies which path to take and " +
        "guessing wrong is costly — do NOT assume. Call the agent tool with op:ask and your ONE " +
        "clarifying question; it routes up to your parent and returns their answer. Ask only for real " +
        "ambiguity you cannot resolve yourself. If op:ask comes back UNRESOLVED, stop that path and " +
        "hand off `blocked` naming the open question — never guess.",
    );
  }
  return parts.join("\n\n");
}

/**
 * One model-facing routing-catalog row: `name — description`, the
 * description flattened to a single line; a bare name when the def is unknown
 * or has no description.
 */
export function catalogLine(name: string, def?: AgentDef): string {
  const description = def?.description.replace(/\s+/g, " ").trim() ?? "";
  return description === "" ? name : `${name} — ${description}`;
}

/**
 * Flags putting the child in JSON event-stream print mode (ephemeral session):
 * `--mode json` makes stdout a stream of session events we parse for per-message
 * usage; piped (non-TTY) stdin still becomes the child's initial prompt, so the
 * stdin prompt delivery is preserved. `--no-session` keeps subagents from
 * polluting the session store.
 */
const JSON_MODE_ARGS = ["--mode", "json", "-p", "--no-session"] as const;

/** Final-answer capture bound: keep the LAST chars of a huge result. */
const RESULT_MAX = 8_000;

/**
 * Split the child's JSON-mode stdout into lines and dispatch each by shape —
 * a jardopi control envelope routes to `onControl`; every other line feeds
 * usage, tail, and final-answer capture off the same stream, no extra tokens.
 */
function consumeChildStream(
  stdout: Readable,
  account: ChildAccount | undefined,
  onTail: ((lines: readonly string[]) => void) | undefined,
  onControl: ((message: ChildControl) => void) | undefined,
  onAssistantText: ((text: string) => void) | undefined,
): void {
  let buffer = "";
  const drain = (line: string): void => {
    if (onControl !== undefined) {
      const control = parseChildControl(line);
      if (control !== undefined) {
        onControl(control);
        return;
      }
    }
    const usage = parseUsageLine(line);
    if (usage !== undefined) account?.observe(usage);
    if (onTail !== undefined) {
      const tail = extractTailLines(line);
      if (tail.length > 0) onTail(tail);
    }
    if (onAssistantText !== undefined) {
      const text = extractAssistantText(line);
      if (text !== undefined) onAssistantText(text);
    }
  };
  stdout.setEncoding("utf8");
  // guard the READ side too — a child dying mid-stream can surface
  // an 'error' on stdout, and an unhandled stream 'error' crashes the host. The
  // 'close'/'error' handlers on the process settle the wait; here we just make
  // sure a late stdout error can't take the host down.
  stdout.on("error", () => {
    // Child gone / pipe reset — no more lines to drain.
  });
  stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      drain(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  });
  stdout.on("end", () => {
    drain(buffer);
  });
}

/** A control reply carries the request `id` it answers; used to name its reply
 *  file. `undefined` for a shape with no string id (dropped — child times out). */
function replyId(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const id = (message as { id?: unknown }).id;
  return typeof id === "string" ? id : undefined;
}

/** Bounded tail of a child's stderr kept for the failure reason. */
const STDERR_TAIL_MAX = 2_000;

/**
 * The reason a child that produced no final answer failed: its exit code (or
 * killing signal) plus a stderr tail, so a startup death reports WHY instead
 * of leaving an empty card. Falls back to a fixed note when stderr was silent.
 */
export function childFailureReason(
  code: number | null,
  signal: NodeJS.Signals | null,
  stderrTail: string,
): string {
  const where = code !== null ? `exit ${code}` : signal !== null ? `killed (${signal})` : "exited";
  const tail = stderrTail.trim();
  return tail === "" ? `${where} — (no output — child died at startup)` : `${where} — ${tail}`;
}

/**
 * Launch a real subagent child in its worktree, prompt fed on stdin, running
 * in JSON mode. Replies flow down via a per-child reply dir the child's gate
 * polls, since stdin must end for `pi --mode json` to build the prompt.
 */
export function launchChild(
  record: AgentRecord,
  def: AgentDef,
  report?: UsageReporter,
  onTail?: (lines: readonly string[]) => void,
  onControl?: (message: ChildControl) => void,
  profile?: string,
  defs?: ReadonlyMap<string, AgentDef>,
): ChildHandle {
  const command = process.env["JARDOPI_SUBAGENT_CMD"] ?? "pi";
  const prompt = buildChildPrompt(def, profile, defs);
  // Per-child reply dir under jardopi's global state (L3 — never the repo).
  const replyDir = mkdtempSync(join(stateDir("subagents"), "chan-"));
  const child = spawn(command, [...JSON_MODE_ARGS, ...childArgs(def, profile)], {
    cwd: record.worktree,
    // pipe stderr (was ignored) so a child that dies at startup can say
    // WHY — its stderr tail becomes the failure reason on a resultless failure.
    stdio: ["pipe", "pipe", "pipe"],
    env: childEnv(process.env, def, replyDir),
  });
  // a child that dies before/while we feed its stdin EPIPEs the
  // write pipe, and an unhandled 'error' on a writable stream throws out of the
  // event loop — taking the whole HOST process down with the dead child. Attach
  // a swallowing listener BEFORE any write; the child's own death is already
  // handled by the process 'error'/'close' paths below, so nothing is owed here.
  child.stdin?.on("error", () => {
    // EPIPE / ERR_STREAM_DESTROYED: the child is gone; the prompt can't land.
  });
  // Deliver the prompt only once the child actually spawned — child.pid is set
  // synchronously on a successful OS-level spawn; undefined ⇒ the spawn failed
  // and the process 'error' path fires below with no live pipe to write. Then
  // close stdin (see the note above — the reply channel is the reply dir, NOT
  // this pipe).
  if (child.pid !== undefined) {
    child.stdin?.write(`${prompt}\n\n${record.task}\n`);
    child.stdin?.end();
  }

  const account = report?.begin(def.name, def.model ?? "");
  // count this child's own tokens (for its done card) while forwarding
  // every observation to the shared accountant unchanged.
  let tokens = 0;
  const counted: ChildAccount = {
    observe: (usage): void => {
      tokens += usage.input + usage.output;
      account?.observe(usage);
    },
    end: (): void => account?.end(),
  };
  // keep a bounded tail of the child's stderr — the failure reason for a
  // child that dies before emitting any final answer. Always consumed so the
  // child never blocks on a full stderr pipe; the swallowing 'error' listener
  // keeps a late pipe reset from taking the host down (same guard as stdout).
  let stderrTail = "";
  if (child.stderr !== null) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("error", () => {
      // Child gone / pipe reset — no more stderr to read.
    });
    child.stderr.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_MAX);
    });
  }
  // the last assistant message WITH text on the stream is the child's
  // final answer — kept bounded so a huge dump can't bloat the record.
  let finalText: string | undefined;
  if (child.stdout !== null) {
    // Always consume stdout so the child never blocks on backpressure; the same
    // stream feeds usage when accounting, the tail when a sink is present,
    // control envelopes when a channel handler is present, and ALWAYS the
    // final-answer capture.
    consumeChildStream(child.stdout, counted, onTail, onControl, (text) => {
      finalText = text.length > RESULT_MAX ? text.slice(-RESULT_MAX) : text;
    });
  }

  const cleanup = (): void => {
    try {
      rmSync(replyDir, { recursive: true, force: true });
    } catch {
      // Dir already gone / not writable — nothing to reclaim.
    }
  };

  const wait = new Promise<ChildOutcome>((resolve) => {
    // `close` (not `exit`) fires after stdout has fully drained, so every usage
    // line is observed — and the final answer captured — before resolution.
    child.on("close", (code, signal) => {
      account?.end();
      cleanup();
      const exitedOk = code === 0;
      // a failed child with no captured answer still reports WHY — its
      // exit code + stderr tail — so the failed card / op:status are never blank.
      const result =
        finalText ?? (exitedOk ? undefined : childFailureReason(code, signal, stderrTail));
      // Spread (not assign undefined) so exactOptionalPropertyTypes stays happy.
      resolve({
        ok: exitedOk,
        ...(result === undefined ? {} : { result }),
        ...(tokens > 0 ? { tokens } : {}),
      });
    });
    child.on("error", (err) => {
      account?.end();
      cleanup();
      // Spawn-level failure (e.g. the binary is missing) — surface the OS error
      // as the reason, never a silent empty failure.
      resolve({
        ok: false,
        result: `failed to launch: ${err.message}`,
        ...(tokens > 0 ? { tokens } : {}),
      });
    });
  });
  return {
    wait,
    cancel: () => child.kill(),
    // Owner→child reply: drop `<replyDir>/<id>.json` for the child's gate to poll
    // (tmp+rename so a poll never reads a half-written file). Reply pipe gone /
    // dir cleaned ⇒ the child fails closed via its request timeout.
    reply: (message: unknown) => {
      const id = replyId(message);
      if (id === undefined) return;
      const file = join(replyDir, `${id}.json`);
      const tmp = `${file}.tmp`;
      try {
        writeFileSync(tmp, JSON.stringify(message));
        renameSync(tmp, file);
      } catch {
        // Child exited / dir removed — drop it; the child fails closed.
      }
    },
  };
}

/**
 * v1 rolling summary: a cheap heuristic from the task. The intended enhancement
 * is a cache-shared fork of the child's context for a true 3-5 word action;
 * kept behind this seam so it can be swapped without touching the manager.
 */
async function heuristicSummary(record: AgentRecord): Promise<string> {
  const words = record.task.trim().split(/\s+/).slice(0, 4).join(" ");
  return words === "" ? "working" : `working: ${words}`;
}

/**
 * The full def roster for a cwd: built-in roles, then user-global
 * (`rosterDir()`) then project overrides — later scopes win on name
 * collision. Malformed override files are dropped; the diagnostic surfaces them.
 */
export function loadAllDefs(cwd: string): Map<string, AgentDef> {
  const merged = rosterAgentDefs(cwd);
  const { defs } = loadAgentDefsFromDirs([rosterDir(), projectAgentsDir(cwd)]);
  for (const [name, def] of defs) {
    // `delegate` is a structural, repo-owned flag for roster role ids (same
    // reasoning as the roster.ts propagation): a stale seeded override
    // that predates the flag must not strip the spawn gate from the one role
    // that needs it. A file that says nothing inherits the base's
    // delegate:true; an explicit `delegate: false` still revokes; non-roster
    // defs are untouched — their file is the whole truth.
    const base = merged.get(name);
    merged.set(
      name,
      isRoleId(name) && base?.delegate === true && def.delegate === undefined
        ? { ...def, delegate: true }
        : def,
    );
  }
  return merged;
}

/**
 * Migrate off old seed files for renamed roles: an old `<oldId>.md` whose
 * bytes still exactly equal its known old bundled seed (never edited) is
 * removed in favor of `<to>.md`; a byte-mismatch is left in place and noted.
 */
function reconcileOldRosterSeeds(): string[] {
  const notices: string[] = [];
  for (const [oldId, { to, body }] of Object.entries(RENAMED_ROLE_SEEDS)) {
    const oldPath = join(rosterDir(), `${oldId}.md`);
    if (!existsSync(oldPath)) continue;
    if (readFileSync(oldPath, "utf8") === body) unlinkSync(oldPath);
    else
      notices.push(`jardopi-subagents: kept your edited ${oldId}.md (role renamed to ${to}.md).`);
  }
  return notices;
}

/**
 * Sidecar sentinel for a file the user has (or is treated as having) hand-edited:
 * recorded in place of a content hash so `seedRoster()` NEVER
 * auto-overwrites the file on any future bundled change. The escape hatches are
 * deleting the file (re-seeds fresh) or a /profile reset (other lane).
 */
export const SEED_EDITED = "edited";

/** Seed-hash sidecar: `<id>.md` → sha256 of the bundled content seeded. */
function seedHashesPath(): string {
  return join(rosterDir(), ".seed-hashes.json");
}

/** sha256 hex of UTF-8 text (seed reconcile). */
function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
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
 * Seed the bundled roster defs into `rosterDir()`, keeping unedited ones in
 * sync via a per-file content-hash sidecar: a hash mismatch means a hand-edit
 * and is never touched again — an unknown pre-sidecar file is treated the same.
 */
export function seedRoster(): string[] {
  const notices = reconcileOldRosterSeeds();
  mkdirSync(rosterDir(), { recursive: true });
  const hashes = readSeedHashes();
  let dirty = false;
  for (const id of ROLE_IDS) {
    let bundled: string;
    try {
      bundled = readFileSync(join(repoAgentsDir(), `${id}.md`), "utf8");
    } catch {
      continue;
    }
    const key = `${id}.md`;
    const dst = join(rosterDir(), key);
    const bundledHash = sha256(bundled);
    if (!existsSync(dst)) {
      writeFileSync(dst, bundled);
      hashes[key] = bundledHash;
      dirty = true;
      continue;
    }
    const fileHash = sha256(readFileSync(dst, "utf8"));
    const recorded = hashes[key];
    if (recorded !== undefined) {
      // A hand-edited file is anchored forever — never clobber a custom edit.
      if (recorded === SEED_EDITED) continue;
      if (fileHash === recorded && bundledHash !== recorded) {
        writeFileSync(dst, bundled);
        hashes[key] = bundledHash;
        dirty = true;
      }
      continue;
    }
    const priorHashes = PRIOR_ROSTER_FILE_HASHES[id] ?? [];
    const unedited = fileHash === bundledHash || priorHashes.includes(fileHash);
    if (unedited) {
      if (fileHash !== bundledHash) writeFileSync(dst, bundled);
      hashes[key] = bundledHash;
    } else {
      // No sidecar and the content matches neither the current bundle nor a
      // known prior — we cannot prove it unedited, so treat it as hand-edited
      // and mark it SEED_EDITED. Recording its own hash here (the old behavior)
      // let the next bundled change overwrite the file, clobbering a pre-sidecar
      // user's custom agent — never do that.
      hashes[key] = SEED_EDITED;
    }
    dirty = true;
  }
  if (dirty) writeFileSync(seedHashesPath(), `${JSON.stringify(hashes, null, 2)}\n`);
  return notices;
}

/**
 * Mark a roster file as hand-edited in the seed sidecar: records
 * `SEED_EDITED` for `fileName` so a future `seedRoster()` never overwrites
 * it. Called after the `/agents` editor rewrites a file's frontmatter.
 */
export function markRosterFileEdited(fileName: string): void {
  mkdirSync(rosterDir(), { recursive: true });
  const hashes = readSeedHashes();
  hashes[fileName] = SEED_EDITED;
  writeFileSync(seedHashesPath(), `${JSON.stringify(hashes, null, 2)}\n`);
}

// ── /agents picker + active-agent "become" ───────────────────────────

/**
 * Session-entry contract for the active agent — READ by jardopi-statusline
 * (`latestCustomData(entries, "jardopi.subagents.active").name`). Keep the type
 * string + `name` field byte-identical on both sides (grep both extensions).
 */
export const ACTIVE_ENTRY = "jardopi.subagents.active";
/** Default/neutral persona: a plain main session (no prompt injection). */
export const DEFAULT_AGENT = "general";

/** One row action the `/agents` picker resolves to (undefined = esc/cancel). */
export type AgentAction =
  | { kind: "use"; name: string }
  | { kind: "task"; name: string }
  | { kind: "edit"; name: string };

const PICKER_MAX_VISIBLE = 12;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 24,
};
/** One-line key hint shown under the list. */
export const PICKER_HINT = "enter use · b task · e edit · q/esc close";

/** Dim separator width above the `/agents` board settings pane (matches the drill-in). */
const SETTINGS_SEP_WIDTH = 48;

/**
 * Prompt-source scope of a roster name: a project override wins →
 * "project"; a built-in roster role id → "built-in"; anything else →
 * "user". Mirrors the layered load's precedence.
 */
export function agentSource(cwd: string, name: string): AgentSource {
  if (existsSync(join(projectAgentsDir(cwd), `${name}.md`))) return "project";
  return isRoleId(name) ? "built-in" : "user";
}

/**
 * What a def will ACTUALLY run as, resolved through the same seam a real
 * spawn uses (alias + auth walk + cooldowns + backstop) — not a bare
 * registry lookup, which misses jardopi's short alias refs.
 */
function effectiveModelFor(ctx: ExtensionContext, def: AgentDef): string {
  if (def.model === undefined || def.model === "") return "";
  let resolved: AgentDef | string;
  try {
    resolved = resolveSpawnDef(def, {
      auth: readAuthMap(),
      routing: activeRouting(ctx.cwd),
      sessionProvider: ctx.model?.provider ?? "",
      quirks,
      cooldowns,
    });
  } catch {
    return "no authed provider";
  }
  if (typeof resolved === "string") return "no authed provider";
  const ref = resolved.model ?? "";
  if (ref === "" || ref === def.model) return "";
  return resolved.effort !== undefined && resolved.effort !== def.effort
    ? `${ref} · effort ${resolved.effort}`
    : ref;
}

/**
 * Resolve one def's settings inputs from the live seams: effective tool
 * allowlist, any tools absent from the live registry, prompt source, and
 * what the model will really run as given auth/quota.
 */
function settingsInputFor(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  def: AgentDef,
): AgentSettingsInput {
  const tools = allowedToolsFor(def, activeProfile(ctx.cwd));
  const known = knownToolSet(pi);
  return {
    source: agentSource(ctx.cwd, def.name),
    tools,
    unknownTools: known === undefined ? [] : tools.filter((tool) => !known.has(tool)),
    modelRef: def.model ?? "",
    effective: effectiveModelFor(ctx, def),
  };
}

/**
 * Picker rows from the active roster: value = agent name, subtitle = the def's
 * description + its resolved model, the current `active` agent marked `*`.
 */
export function buildAgentRows(cwd: string, active: string = DEFAULT_AGENT): SelectItem[] {
  const rows: SelectItem[] = [];
  for (const [name, def] of rosterAgentDefs(cwd)) {
    const subtitle =
      def.model !== undefined && def.model !== ""
        ? `${def.description}  ${def.model}`
        : def.description;
    rows.push({ value: name, label: name === active ? `${name} *` : name, description: subtitle });
  }
  return rows;
}

/**
 * The picker component: a `SelectList` (Enter → `use`, Esc → cancel) wrapped
 * so `b`/`e` on the hovered row resolve `task`/`edit` instead. The hovered
 * row's settings block renders below the list at the picker's true width.
 */
export function createAgentPicker(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (result: AgentAction | undefined) => void,
  details?: ReadonlyMap<string, LineBuilder>,
  framed: boolean = false,
): Component {
  const list = new SelectList(items, PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  list.onSelect = (item): void => {
    done({ kind: "use", name: item.value });
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return {
    render(width: number): string[] {
      const lines = [...list.render(width)];
      const selected = list.getSelectedItem();
      const build = selected === null ? undefined : details?.get(selected.value);
      if (build !== undefined) {
        const block = build(width);
        if (block.length > 0) lines.push(...block);
      }
      if (!framed) lines.push(PICKER_HINT);
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (data === "b" || data === "e") {
        const item = list.getSelectedItem();
        if (item !== null) done({ kind: data === "b" ? "task" : "edit", name: item.value });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/** Rows visible at once in the tools toggle picker. */
const TOOLS_TOGGLE_MAX_VISIBLE = 14;

/**
 * The tools-toggle pane's title + hint lines, naming the scope it saves to:
 * a role editing its `work` list must not read as editing tools globally.
 */
export function toolsToggleChrome(scope: ToolsPickScope): { title: string; hint: string[] } {
  const title = scope.editingBase
    ? `tools — ${scope.roleId} (base list)`
    : `tools — ${scope.roleId} (${scope.profile} profile)`;
  const scopeNote = scope.editingBase
    ? "saves to the base list (all profiles)"
    : `saves to the "${scope.profile}" list · base list unchanged`;
  const keys = ["space toggle", "enter save"];
  if (scope.canEditBase && !scope.editingBase) keys.push("b edit base list");
  keys.push("q/esc cancel");
  return { title, hint: [scopeNote, keys.join(" · ")] };
}

/**
 * A checkbox toggle list over `options`: space toggles, enter resolves the
 * checked list, esc cancels. Built on `SelectList` (no native multi-select) —
 * a toggle rebuilds the list with fresh labels, preserving the cursor.
 */
export function createToolsToggle(
  options: readonly string[],
  checked: Set<string>,
  scope: ToolsPickScope,
  listTheme: SelectListTheme,
  done: (result: ToolsPickResult) => void,
): Component {
  const chrome = toolsToggleChrome(scope);
  let selectedIndex = 0;
  const build = (): SelectList => {
    const items: SelectItem[] = options.map((name) => ({
      value: name,
      label: `${checked.has(name) ? "[x]" : "[ ]"} ${name}`,
    }));
    const list = new SelectList(items, TOOLS_TOGGLE_MAX_VISIBLE, listTheme);
    list.setSelectedIndex(selectedIndex);
    list.onSelectionChange = (item): void => {
      selectedIndex = options.indexOf(item.value);
    };
    list.onCancel = (): void => done({ kind: "cancel" });
    list.onSelect = (): void =>
      done({ kind: "save", tools: options.filter((name) => checked.has(name)) });
    return list;
  };
  let list = build();
  return {
    render(width: number): string[] {
      return clampLines([chrome.title, ...list.render(width), ...chrome.hint], width);
    },
    handleInput(data: string): void {
      if (data === " ") {
        const item = list.getSelectedItem();
        if (item !== null) {
          if (checked.has(item.value)) checked.delete(item.value);
          else checked.add(item.value);
          list = build(); // relabel the toggled row, cursor preserved
        }
        return;
      }
      if ((data === "b" || data === "B") && scope.canEditBase && !scope.editingBase) {
        done({ kind: "editBase" });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/**
 * The tools-editing seam handed to `editRole`: the known tool set, the toggle
 * picker over it, and the seed-sidecar anchor so a rewritten file is never
 * reconciled away.
 */
export function buildToolsEditor(pi: ExtensionAPI, ctx: ExtensionContext): ToolsEditor {
  const known = knownToolSet(pi);
  return {
    knownTools: known === undefined ? [...BUILTIN_TOOL_NAMES] : [...known].toSorted(),
    markEdited: markRosterFileEdited,
    pickTools: (options, checked, scope) =>
      mountBoard<ToolsPickResult>(
        ctx,
        (done) => createToolsToggle(options, new Set(checked), scope, getSelectListTheme(), done),
        { height: "centered" },
      ),
  };
}

/**
 * The active agent's system-prompt persona, injected per turn via
 * `before_agent_start` (chained onto Pi's assembled prompt). The neutral
 * `general` default injects nothing — it is the normal main session.
 */
export function personaBlock(def: AgentDef): string {
  return (
    `<jardopi-active-agent name="${def.name}">\n` +
    `You are now acting as the "${def.name}" agent for this session.\n${def.prompt}\n` +
    `</jardopi-active-agent>`
  );
}

/**
 * Real "become" application: resolve the def's `provider/model` in the live
 * registry and apply it + its effort. Missing API keys make `setModel`
 * return false — reported, not thrown; the persona prompt still applies.
 */
export async function applyPersonaReal(
  pi: ExtensionAPI,
  def: AgentDef,
  ctx: ExtensionContext,
): Promise<string> {
  const notes: string[] = [];
  if (def.model !== undefined && def.model !== "") {
    const slash = def.model.indexOf("/");
    const model =
      slash > 0
        ? ctx.modelRegistry.find(def.model.slice(0, slash), def.model.slice(slash + 1))
        : undefined;
    if (model === undefined) notes.push(`model ${def.model} unresolved`);
    else
      notes.push(
        (await pi.setModel(model)) ? `model ${def.model}` : `model ${def.model} unavailable`,
      );
  }
  if (def.effort !== undefined) {
    pi.setThinkingLevel(def.effort);
    notes.push(`effort ${def.effort}`);
  }
  return notes.join(", ");
}

// Session-scoped "authed but engine unavailable" markers (GPT-5.6 Luna over
// ChatGPT OAuth) — distinct from not-authed in the walk.
const quirks = createQuirkRegistry();

// Session-scoped runtime-exhaustion markers: a child failing on a
// quota/rate-limit signal cools its provider down, and the walk skips it
// until the TTL resets (5 min, doubling per repeat up to 60).
const cooldowns = createCooldownRegistry();

/**
 * Mark a failed child's provider cooling-down when its failure reason carries
 * an exhaustion signal. The def's model here is the resolved provider/model
 * ref, so its prefix is the provider that just exhausted.
 */
export function noteExhaustion(
  registry: CooldownRegistry,
  def: AgentDef,
  outcome: ChildOutcome,
): string | undefined {
  if (outcome.ok || outcome.result === undefined || !isExhaustionSignal(outcome.result)) {
    return undefined;
  }
  const slash = def.model?.indexOf("/") ?? -1;
  if (def.model === undefined || slash <= 0) return undefined;
  const provider = def.model.slice(0, slash);
  registry.noteExhausted(provider);
  return provider;
}

const realWiring: SubagentWiring = {
  loadDefs: loadAllDefs,
  diagnostics: (cwd) => loadAgentDefsFromDirs([rosterDir(), projectAgentsDir(cwd)]).diagnostics,
  resolveDef: (def, ctx) =>
    resolveSpawnDef(def, {
      auth: readAuthMap(),
      routing: activeRouting(ctx.cwd),
      sessionProvider: ctx.model?.provider ?? "",
      quirks,
      cooldowns,
    }),
  managerFor: (cwd, onPill, report, hooks) =>
    new AgentManager({
      repoRoot: cwd,
      worktreeRoot: join(projectDir("subagents", cwd), "worktrees"),
      git: gitRunner,
      launch: (record, def, onTail, onControl) => {
        // resolve any per-profile tools map against the session's active
        // profile at spawn time (the child runs in a worktree, so the profile
        // comes from the session cwd, not the child's cwd). The loaded defs feed
        // the delegation catalog (name — description per spawnable agent).
        const handle = launchChild(
          record,
          def,
          report,
          onTail,
          onControl,
          activeProfile(cwd),
          loadAllDefs(cwd),
        );
        // a quota/rate-limit failure cools the child's provider down so
        // the next spawn's walk routes around it until the window resets.
        void handle.wait.then((outcome) => {
          noteExhaustion(cooldowns, def, outcome);
        });
        // the resolved wait IS the finish moment — surface it (with the
        // result + token count) to the done-card hook. Never rejects.
        const finished = hooks?.onFinish;
        if (finished !== undefined) {
          void handle.wait.then((outcome) => {
            finished(record, outcome);
          });
        }
        return handle;
      },
      summarize: heuristicSummary,
      now: () => Date.now(),
      idFor: (ordinal) => `agent-${ordinal + 1}`,
      token: worktreeToken,
      mergeWorktree: (record) => mergeWorktreeReal(record, cwd),
      pruneWorktree: (record) => pruneWorktreeReal(record, cwd),
      onChange: (records) => onPill(renderPill(records)),
      // Spread (not assign undefined) so exactOptionalPropertyTypes stays happy.
      ...(hooks === undefined
        ? {}
        : { onPermissionRequest: hooks.onPermissionRequest, onMessage: hooks.onMessage }),
    }),
  applyPersona: applyPersonaReal,
};

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("spawn"),
      Type.Literal("list"),
      Type.Literal("status"),
      Type.Literal("wait"),
      Type.Literal("cancel"),
      Type.Literal("send"),
      Type.Literal("merge"),
      Type.Literal("prune"),
      Type.Literal("collisions"),
      Type.Literal("ask"),
    ],
    {
      description:
        "spawn a subagent · list active agents · status of one · wait for one to finish and return its result (prefer over polling status) · cancel aborts a running agent (settles as failed; an isolated worktree is discarded) · send drops a message a running agent reads at its next turn · merge a finished isolated agent's worktree into the working tree then prune it · prune (discard) a finished agent's worktree · collisions previews which tickets touch overlapping files so you serialize instead of colliding · ask (subagents only) routes a clarifying question up to your parent on an ambiguous fork instead of guessing",
    },
  ),
  name: Type.Optional(Type.String({ description: "agent def name (op:spawn)" })),
  task: Type.Optional(Type.String({ description: "what the subagent should do (op:spawn)" })),
  id: Type.Optional(
    Type.String({ description: "agent id (op:status|wait|cancel|send|merge|prune)" }),
  ),
  message: Type.Optional(
    Type.String({
      description:
        "op:send — the message to deliver to the running subagent (new/changed instructions, " +
        "extra context); it reads the note at its next turn",
    }),
  ),
  timeoutS: Type.Optional(
    Type.Number({
      description:
        "op:wait — bounded recheck: return the agent's LIVE status after this many seconds " +
        "instead of blocking the full default (600s). Use short values to interleave other work",
    }),
  ),
  worktree: Type.Optional(
    Type.Boolean({
      description:
        "op:spawn — run the subagent in an isolated git worktree (for parallel/risky edits you'll merge back); default false runs it in place in the repo",
    }),
  ),
  ticket: Type.Optional(
    Type.String({
      description:
        "op:spawn — bind this worktree agent to a task-board ticket id (any prefix); a clean op:merge then auto-closes that ticket",
    }),
  ),
  tickets: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "op:collisions — task ids about to fire as a batch; omit to preview the whole board for file overlaps",
    }),
  ),
  question: Type.Optional(
    Type.String({
      description:
        "op:ask — the ONE clarifying question to route up to your parent when a fork is genuinely ambiguous; you get their answer back. Never guess in place of asking",
    }),
  ),
});

interface SubagentDetails {
  op: string;
  id?: string;
  count?: number;
}

function ok(
  text: string,
  details: SubagentDetails,
): {
  content: Array<{ type: "text"; text: string }>;
  details: SubagentDetails;
} {
  return { content: [{ type: "text", text }], details };
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

function renderRecord(record: AgentRecord): string {
  return `${record.id}  ${record.name}  [${record.status}]  ${record.summary}`;
}

// Fail-closed op:ask results. Neither fabricates an answer: when the
// ambiguity cannot be resolved the model is told to STOP the ambiguous path and
// hand off `blocked` naming the open question — the ask-never-assume house rule.
const ASK_NO_PARENT =
  "UNRESOLVED — you have no parent to ask (you are the top-level agent). Do NOT guess: " +
  "you are talking to the user directly, so put the clarifying question to them in your reply " +
  "before proceeding (use whatever ask-the-user tool your host offers if one exists).";
const ASK_TIMED_OUT =
  "UNRESOLVED — your parent did not answer in time. Do NOT guess or assume a default. Stop this " +
  "ambiguous path and end your run with a `blocked` handoff naming the open question.";

/**
 * Drained parent notes rendered for the child model — the op:ask ride-along
 * and the turn-boundary system-prompt block share this text, so an op:send
 * note reads identically wherever it lands.
 */
export function parentNotesText(notes: readonly string[]): string {
  return (
    "MESSAGE FROM YOUR PARENT (mid-task update — adjust course accordingly):\n" +
    notes.map((note) => `- ${note}`).join("\n")
  );
}

/** Longest settled-notice brief (the result's first line, capped). */
const NOTICE_BRIEF_MAX = 120;

/**
 * One settled-notice line (model-facing): id, name, outcome, and the first
 * line of the result as a brief — enough to route, never the whole answer
 * (op:status serves that on demand; L4 keeps the push cheap).
 */
export function settledNoticeText(record: AgentRecord, outcome: ChildOutcome): string {
  const first = (outcome.result ?? "").split("\n", 1)[0]?.trim() ?? "";
  const brief =
    first.length > NOTICE_BRIEF_MAX ? `${first.slice(0, NOTICE_BRIEF_MAX - 1)}…` : first;
  const head = `${record.id} (${record.name}) ${outcome.ok ? "done" : "failed"}`;
  return brief === "" ? head : `${head} — ${brief}`;
}

/** The completion-push block appended to the orchestrator's next-turn prompt. */
export function settledNoticesBlock(notices: readonly string[]): string {
  return (
    "<jardopi-subagents-settled>\nBackground subagents settled since your last turn:\n" +
    `${notices.join("\n")}\n` +
    "Fetch a full result with the agent tool (op:status <id>); op:merge <id> lands an " +
    "isolated worktree.\n</jardopi-subagents-settled>"
  );
}

/** Tail rows echoed under a RUNNING agent's op:status one-liner. */
const STATUS_TAIL_ROWS = 8;

/**
 * The op:status text for one record — the ONE renderer shared by op:status
 * and op:wait, so a settled agent reads identically whichever asked. A
 * running one shows its one-liner plus recent activity.
 */
export function statusText(record: AgentRecord): string {
  if (record.status === "done" || record.status === "failed") {
    // a structured handoff is served as the parent-actionable result;
    // branch artifacts name the worktree merge target. Fall back to the verbatim
    // freeform answer when the child emitted no valid handoff.
    if (record.handoff !== undefined) {
      const mergeTarget = record.isolated === true ? record.worktree : undefined;
      return `${renderRecord(record)}\n--- handoff ---\n${renderHandoff(record.handoff, mergeTarget)}`;
    }
    if (record.result !== undefined) {
      return `${renderRecord(record)}\n--- result ---\n${record.result}`;
    }
  }
  const recent = (record.tail ?? []).slice(-STATUS_TAIL_ROWS);
  return recent.length === 0
    ? renderRecord(record)
    : `${renderRecord(record)}\n${recent.join("\n")}`;
}

/** Manager surface op:wait needs (structural, so a fake is trivial to test). */
interface WaitableManager {
  waitFor: (id: string) => Promise<AgentRecord | undefined>;
  status: (id: string) => AgentRecord | undefined;
}

/** Safety timeout so op:wait on a hung child returns instead of blocking forever. */
const WAIT_TIMEOUT_MS = 10 * 60 * 1_000;

/**
 * Await an agent's settle with a timeout: resolves the finished record,
 * or — if `timeoutMs` elapses first — the still-running record so the tool reports
 * live status instead of hanging. Unknown id resolves `undefined`.
 */
export async function waitForSettle(
  manager: WaitableManager,
  id: string,
  timeoutMs: number,
): Promise<AgentRecord | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onTimeout = new Promise<AgentRecord | undefined>((resolve) => {
    timer = setTimeout(() => resolve(manager.status(id)), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([manager.waitFor(id), onTimeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Wire the `agent` tool + `/agents` command using injected seams. */
export function registerSubagents(pi: ExtensionAPI, wiring: SubagentWiring): void {
  const managers = new Map<string, AgentManager>();
  // the child-side ask channel — injected in tests, else auto-detected
  // from the channel env markers. Present ⇒ this process is a subagent that
  // can escalate an ambiguous fork to its parent via op:ask; absent ⇒ op:ask
  // fails closed (no parent to ask).
  const askChannel = wiring.askChannel ?? autoQuestionChannel();
  // One accountant per extension load, shared across every cwd's manager (and so
  // every child), so token usage aggregates across concurrent agents and flows
  // back to the parent session via appendEntry — the only channel (L1).
  const accountant: UsageReporter = new UsageAccountant({
    appendEntry: (type, data) => pi.appendEntry(type, data),
    now: () => Date.now(),
  });
  // lifecycle note cards — display-only custom entries in the chat
  // transcript. The custom-entry seam renders live, never joins LLM context,
  // and never starts a turn; the emitter is just `pi.appendEntry`, so tests
  // capture cards off the fake pi with no live UI.
  const emitCard: CardEmitter = (card) => {
    pi.appendEntry(CARD_ENTRY, card);
  };
  pi.registerEntryRenderer(CARD_ENTRY, (entry, options, theme) => {
    const card = validateCard(entry.data);
    if (card === undefined) return undefined;
    // ctrl+o re-invokes this factory with options.expanded flipped (the host
    // rebuilds the component), so a done/failed card unfolds its full answer.
    const expanded = options.expanded;
    return {
      render: (width: number): string[] =>
        clampLines(renderCard(card, width, boundTheme(theme).fg, expanded), width),
      invalidate: (): void => {
        // stateless — the entry data + live theme are read on each render
      },
    };
  });
  // The pill writes through whatever ctx is current, never a captured one — a
  // `/reload` (or session switch) invalidates the old ctx, and an agent that
  // finishes after the reload must not write to it. The guard swallows exactly
  // that stale write.
  let liveCtx: ExtensionContext | undefined;
  // C: the belowEditor live-agent widget re-renders on demand via
  // `pokeWidget` — poked on every record change (through setPill below) and once
  // a second while an agent is active (the tick in mountWidget) so elapsed
  // advances. Undefined until a TUI session mounts the widget.
  let pokeWidget: (() => void) | undefined;
  let widgetTimer: ReturnType<typeof setInterval> | undefined;
  // finished-row display tuning (profile `subagents.widget`, L10) — refreshed
  // each session_start so a profile edit lands on the next session.
  let widgetPrefs: WidgetPrefs = DEFAULT_WIDGET_PREFS;
  const setPill = (text: string | undefined): void => {
    try {
      liveCtx?.ui.setStatus("subagents", text);
    } catch {
      // ctx invalidated by a reload/session replacement — drop the stale write.
    }
    pokeWidget?.();
  };
  // completion push — when a child settles, the orchestrator MODEL learns at
  // its NEXT turn boundary (the before_agent_start hook below appends these to
  // the chained system prompt), so it never needs to poll op:status. Distinct
  // from the display-only done card, which stays out of LLM context. A notice
  // the model already consumed via op:wait / op:status is dropped — never told
  // twice. Injection is one turn's cache bust, only when something settled.
  const settledNotices: Array<{ id: string; text: string }> = [];
  const dropSettledNotice = (id: string): void => {
    for (let i = settledNotices.length - 1; i >= 0; i -= 1) {
      if (settledNotices[i]?.id === id) settledNotices.splice(i, 1);
    }
  };
  // channel seams — read the CURRENT liveCtx at call time (like setPill),
  // so a child's ask surfaces in whatever session is live now, guarded the same
  // way. Every failure path (no live ctx, stale ctx) FAILS CLOSED: deny.
  const controlHooks: SubagentControlHooks = {
    onPermissionRequest: async (record, query): Promise<PermDecision> => {
      // the blocked card lands in the transcript even when the ask is
      // about to fail closed — the human sees WHY the pill flipped.
      emitCard({ kind: "blocked", id: record.id, name: record.name, query: describeQuery(query) });
      const ctx = liveCtx;
      if (ctx === undefined) return "deny";
      try {
        // Reuse jardopi-permissions' 4-choice prompt; "always" collapses to a
        // one-shot decision (persisting a child-scoped rule is out of scope).
        const choice = await ctx.ui.select(
          `Subagent ${record.name} — allow ${describeQuery(query)}?`,
          ["allow once", "deny once", "always allow", "always deny"],
        );
        return choice === "allow once" || choice === "always allow" ? "allow" : "deny";
      } catch {
        return "deny";
      }
    },
    onMessage: async (record, message): Promise<string | void> => {
      const ctx = liveCtx;
      if (message.kind === "progress") {
        ctx?.ui.notify(`subagent ${record.name}: ${message.text}`, "info");
        return;
      }
      if (ctx === undefined) return "";
      try {
        if (message.kind === "confirm") {
          return (await ctx.ui.confirm(`Subagent ${record.name}`, message.text)) ? "yes" : "no";
        }
        return (await ctx.ui.input(`Subagent ${record.name}: ${message.text}`)) ?? "";
      } catch {
        return "";
      }
    },
    // the done/failed card — emitted the moment a child's wait resolves,
    // carrying the child's token count and the FULL result so
    // ctrl+o can expand the whole answer inline; collapsed shows its first line.
    onFinish: (record, outcome): void => {
      emitCard({
        kind: "done",
        id: record.id,
        name: record.name,
        ok: outcome.ok,
        elapsedMs: Math.max(0, Date.now() - record.startedAt),
        ...(outcome.result === undefined ? {} : { result: outcome.result }),
        ...(outcome.tokens === undefined ? {} : { tokens: outcome.tokens }),
        ...(record.isolated === true ? { isolated: true } : {}),
      });
      // queue the model-visible settle notice for the next turn boundary.
      settledNotices.push({ id: record.id, text: settledNoticeText(record, outcome) });
    },
  };
  const managerFor = (ctx: ExtensionContext): AgentManager => {
    liveCtx = ctx;
    const existing = managers.get(ctx.cwd);
    if (existing !== undefined) return existing;
    const created = wiring.managerFor(ctx.cwd, setPill, accountant, controlHooks);
    managers.set(ctx.cwd, created);
    return created;
  };

  // Mount the live-agent widget below the editor for a TUI session. The factory
  // reads the live manager + theme on every render, so a `pokeWidget()` (record
  // change, or the elapsed tick) is all a refresh needs. clampLines guarantees a
  // row can never overflow the terminal width and crash the TUI.
  const mountWidget = (ctx: ExtensionContext): void => {
    ctx.ui.setWidget(
      "jardopi.subagents",
      (tui, theme) => {
        pokeWidget = (): void => {
          tui.requestRender();
        };
        return {
          render(width: number): string[] {
            const mgr = liveCtx === undefined ? undefined : managers.get(liveCtx.cwd);
            const records = mgr === undefined ? [] : mgr.list();
            return clampLines(
              renderWidget(records, Date.now(), boundTheme(theme).fg, widgetPrefs),
              width,
            );
          },
          invalidate(): void {
            // nothing cached; data + theme are read live on each render
          },
        };
      },
      { placement: "belowEditor" },
    );
    // Advance elapsed once a second, but only while an agent is active so an idle
    // session never re-renders. Structural changes refresh via setPill instead.
    widgetTimer ??= setInterval(() => {
      const mgr = liveCtx === undefined ? undefined : managers.get(liveCtx.cwd);
      if (mgr === undefined) return;
      const records = mgr.list();
      // Tick while anything is active OR a finished row is still lingering, so
      // the linger window expires on schedule even after the last agent
      // settles. Hold mode needs no expiry tick — a held row is frozen and
      // re-renders on record changes (merge/prune) via setPill instead.
      if (
        hasActive(records) ||
        (!widgetPrefs.holdFinished &&
          hasRecentFinished(records, Date.now(), widgetPrefs.finishedTtlMs))
      ) {
        pokeWidget?.();
      }
    }, 1_000);
    widgetTimer.unref?.();
  };

  // The agent the main session is currently ACTING AS (session-scoped, reset to
  // `general` each session_start). Drives the per-turn persona injection below;
  // the statusline reads it off the `jardopi.subagents.active` entry.
  let activeAgent = DEFAULT_AGENT;
  // True only after an EXPLICIT become (the picker's Enter) applied a def's
  // tool allowlist to the live session. The never-become'd default
  // session is never restricted and spawns freely.
  let explicitBecome = false;

  /**
   * Resolve + cost-gate a def and spawn it as a background worktree child. The
   * single spawn path shared by the `agent` tool and the picker's `b` action;
   * returns the record on success or an error string.
   */
  const spawnAgent = async (
    name: string,
    task: string,
    ctx: ExtensionContext,
    worktree = false,
    ticket?: string,
  ): Promise<AgentRecord | string> => {
    const defs = wiring.loadDefs(ctx.cwd);
    const def = defs.get(name);
    if (def === undefined) {
      const available = [...defs.keys()].join(", ") || "none";
      return `no agent def "${name}". Available: ${available}`;
    }
    let spawnDef = def;
    if (wiring.resolveDef !== undefined) {
      const resolved = wiring.resolveDef(def, ctx);
      if (typeof resolved === "string") return resolved;
      spawnDef = resolved;
    }
    // Fable 5 is API-only (~$10/$50 per 1M) — gate the first spawn behind
    // an explicit user confirmation, persisted per profile.
    if (spawnDef.model !== undefined && requiresCostConfirmation(spawnDef.model)) {
      const profile = activeProfile(ctx.cwd);
      if (!isModelConfirmed(profile, spawnDef.model)) {
        const confirmed = await ctx.ui.confirm(
          "Confirm paid model",
          `${spawnDef.model} is API-only (~$10 in / $50 out per 1M tokens). Spawn anyway?`,
        );
        if (!confirmed) return `spawn cancelled: ${spawnDef.model} not confirmed by user`;
        confirmModel(profile, spawnDef.model);
      }
    }
    const record = await managerFor(ctx).spawn(spawnDef, task, {
      worktree,
      // Spread (not assign undefined) so exactOptionalPropertyTypes stays happy.
      ...(ticket !== undefined && ticket !== "" ? { ticket } : {}),
    });
    // no spawn card — the below-editor live widget already shows the new
    // agent; carding every spawn floods the transcript. A card lands only when
    // the agent SETTLES (done/failed/blocked/merged).
    return record;
  };

  /**
   * "Become" an agent: record it as active and adopt its model + effort,
   * resolved through the same auth-aware path real spawns use, so "become"
   * adopts a model that actually runs. A resolution failure is surfaced.
   */
  const useAgent = async (name: string, ctx: ExtensionContext): Promise<void> => {
    activeAgent = name;
    pi.appendEntry(ACTIVE_ENTRY, { name });
    let note = "";
    const def = wiring.loadDefs(ctx.cwd).get(name);
    if (def !== undefined && wiring.applyPersona !== undefined) {
      let resolvedDef: AgentDef | undefined = def;
      if (wiring.resolveDef !== undefined) {
        const resolved = wiring.resolveDef(def, ctx);
        if (typeof resolved === "string") {
          resolvedDef = undefined;
          note = resolved;
        } else {
          resolvedDef = resolved;
        }
      }
      if (resolvedDef !== undefined) note = await wiring.applyPersona(pi, resolvedDef, ctx);
    }
    // an explicit become adopts the def's TOOL surface too — the SAME
    // allowlist a spawned child gets (allowedToolsFor: default fallback + the
    // delegate gate, so `agent` survives only for delegate:true defs).
    // Only this explicit path restricts; session start never does.
    if (def !== undefined) {
      const tools = allowedToolsFor(def, activeProfile(ctx.cwd));
      pi.setActiveTools(tools);
      explicitBecome = true;
      ctx.ui.notify(`persona ${name}: tools restricted to ${tools.join(", ")}`, "info");
    }
    ctx.ui.notify(
      note === "" ? `agent: now acting as ${name}` : `agent: now acting as ${name} (${note})`,
      "info",
    );
  };

  // The ONE turn-boundary injection point (a single handler so the three
  // blocks compose instead of last-writer-wins on systemPrompt):
  //   1. persona — while a non-neutral agent is active, its persona block (the
  //      durable half of "become"; `general` injects nothing). Fires per turn,
  //      so the persona tracks the live selection without a reload.
  //   2. parent notes (CHILD side) — unsolicited op:send notes drained from the
  //      reply dir, so a mid-task parent message reaches the child model at its
  //      next turn even if it never op:asks.
  //   3. completion push (PARENT side) — settled-agent notices, drained once.
  pi.on("before_agent_start", async (event, ctx) => {
    const blocks: string[] = [];
    if (activeAgent !== DEFAULT_AGENT) {
      const def = wiring.loadDefs(ctx.cwd).get(activeAgent);
      if (def !== undefined && def.prompt.trim() !== "") blocks.push(personaBlock(def));
    }
    const notes = askChannel?.drain?.() ?? [];
    if (notes.length > 0) blocks.push(parentNotesText(notes));
    if (settledNotices.length > 0) {
      blocks.push(settledNoticesBlock(settledNotices.splice(0).map((notice) => notice.text)));
    }
    if (blocks.length === 0) return undefined;
    return { systemPrompt: `${event.systemPrompt}\n\n${blocks.join("\n\n")}` };
  });

  // Refresh live ctx + reset active agent for the new session, seed the
  // user-editable roster dir (idempotent, never clobbers a hand-edit), and
  // surface malformed defs as warnings — never fatal.
  pi.on("session_start", async (_event, ctx): Promise<void> => {
    liveCtx = ctx;
    activeAgent = DEFAULT_AGENT;
    explicitBecome = false;
    // Resolve the active profile ONCE per session_start (was 4× fs re-reads) and
    // thread the value through the widget prefs + the deferred diagnostics below
    // (perf: each read within a session yields the same profile anyway).
    const profile = activeProfile(ctx.cwd);
    widgetPrefs = readWidgetPrefs(profile, (message) => ctx.ui.notify(message, "warning"));
    if (ctx.mode === "tui") mountWidget(ctx);
    // Defer roster seeding + its diagnostics a tick past first paint: the widget
    // above is what the first frame needs, and none of this gates the turn.
    // seedRoster runs first so the later loadDefs sees the seeded files.
    setTimeout(() => {
      for (const notice of seedRoster()) ctx.ui.notify(notice, "warning");
      for (const diagnostic of wiring.diagnostics?.(ctx.cwd) ?? []) {
        ctx.ui.notify(
          `subagents: skipped malformed agent def ${diagnostic.file} — ${diagnostic.reason}`,
          "warning",
        );
      }
      const knownTools = knownToolSet(pi);
      // `base` is exempt in the linter itself; DEFAULT_PROFILE + the active one are
      // always valid even before their profile file exists on disk.
      const knownProfiles = new Set<string>([DEFAULT_PROFILE, profile, ...listProfiles()]);
      // Tool names are validated only for the ACTIVE profile's resolved list —
      // other profiles' lists reference tools their own extension gate loads.
      for (const [name, def] of wiring.loadDefs(ctx.cwd)) {
        for (const issue of lintAgentDef(`${name}.md`, def, knownTools, knownProfiles, profile)) {
          ctx.ui.notify(issue, "warning");
        }
      }
      // validate the profile.subagents per-role overrides once — a dead
      // role key or an unavailable/deauthed model warns and falls back to the
      // role's `.md` default (never crashes the roster).
      resolveRoleOverrides(profile, {
        auth: readAuthMap(),
        now: Date.now(),
        onBadKey: (message) => ctx.ui.notify(message, "warning"),
      });
    }, 0);
  });

  pi.on("session_shutdown", async (_event, _ctx): Promise<void> => {
    if (widgetTimer !== undefined) {
      clearInterval(widgetTimer);
      widgetTimer = undefined;
    }
    // stop every running child and prune every isolated worktree, so a
    // session exit never orphans a child process or leaks a worktree.
    await Promise.all([...managers.values()].map((manager) => manager.shutdown()));
  });

  // the model-facing routing catalog — every loaded def (roster +
  // user-global + project) as a compact `name — description` row appended to
  // the tool description. The description is static at registration and the
  // defs resolve against the register-time cwd, so a roster edit refreshes it
  // only on a session restart (prompt-level guidance only — the per-spawn
  // child DELEGATION catalog in buildChildPrompt stays live).
  let catalog = "";
  try {
    const rows = [...wiring.loadDefs(process.cwd()).values()].map((def) =>
      catalogLine(def.name, def),
    );
    if (rows.length > 0) catalog = ` Agents: ${rows.join("; ")}.`;
  } catch {
    // Unreadable defs — register the tool without a catalog rather than fail.
  }
  // Shared compact card for the `agent` tool's own result. This is the tool-call
  // result surface only — the pinned lifecycle widget (CARD_ENTRY / footer pill)
  // is a separate registerEntryRenderer/setStatus surface and is untouched, so
  // there is no double-render. The op:status/op:wait results are chiefly model-
  // facing (the human reads the rich done/failed card), so the generic full-text
  // expand behind ctrl+o keeps them one line while preserving the answer.
  const agentCard = genericToolCard({
    target: (args): string => {
      const op = strArg(args, "op") ?? "";
      const ref = strArg(args, "id") ?? strArg(args, "name") ?? "";
      return ref === "" ? op : `${op} ${ref}`;
    },
  });
  pi.registerTool({
    name: "agent",
    label: "Subagent",
    description:
      "Background subagents. op:spawn name+task starts one (name is an agent def) — it " +
      "runs in place by default, or pass worktree:true to isolate it in a git worktree " +
      "for parallel/risky edits, and ticket:<id> to bind it to a task so a clean merge " +
      "auto-closes that ticket; op:list shows active agents; op:status id shows one " +
      "agent's state + recent activity while it runs, and returns its full final answer " +
      "once it is done; op:wait id blocks until the agent finishes and returns its result " +
      "(prefer this over polling op:status in a loop — pass timeoutS for a bounded recheck " +
      "that returns live status instead); op:cancel id aborts a running agent (it settles " +
      "as failed, an isolated worktree is discarded); op:send id message:… delivers a note " +
      "a running agent reads at its next turn; op:merge id folds a finished " +
      "isolated agent's worktree into the working tree and prunes it; op:prune id discards " +
      "a worktree; op:collisions tickets:[…] previews which of a batch's tickets touch " +
      "overlapping files and recommends a serialization order. When an agent settles you " +
      "are notified on your next turn — no need to poll. A footer pill tracks running agents." +
      catalog,
    parameters,
    ...toolCardRenderers("agent", agentCard),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (params.op === "ask") {
        // ask-never-assume: route a clarifying question UP the child↔parent
        // channel to the parent instead of guessing. Fails closed — no channel or
        // no answer yields clearly-marked UNRESOLVED guidance, never an invented
        // answer the model would act on.
        const question = params.question?.trim() ?? "";
        if (question === "") return fail("op:ask requires a question");
        if (askChannel === undefined) return ok(ASK_NO_PARENT, { op: "ask" });
        const result = await askChannel.ask(question);
        // Any unsolicited parent notes (op:send) that arrived meanwhile ride
        // along with the answer, so the child sees them without waiting for
        // its next turn boundary. Drain consumes — no double delivery.
        const notes = askChannel.drain?.() ?? [];
        const answer = result.resolved ? result.answer : ASK_TIMED_OUT;
        return ok(notes.length === 0 ? answer : `${answer}\n\n${parentNotesText(notes)}`, {
          op: "ask",
        });
      }
      const manager = managerFor(ctx);
      if (params.op === "list") {
        const records = manager.list();
        // A finished agent's line hints at where its answer lives.
        const lines = records.map((record) =>
          record.result !== undefined && (record.status === "done" || record.status === "failed")
            ? `${renderRecord(record)}  (op:status ${record.id} for result)`
            : renderRecord(record),
        );
        return ok(records.length === 0 ? "no active agents" : lines.join("\n"), {
          op: "list",
          count: records.length,
        });
      }
      if (params.op === "collisions") {
        // deterministic, zero-LLM preflight — which of these tickets touch
        // overlapping files, and the serialization that avoids merge conflicts.
        const report = collisionReport(ctx.cwd, params.tickets);
        return ok(renderCollisionReport(report), {
          op: "collisions",
          count: report.scopes.length,
        });
      }
      if (params.op === "status") {
        if (params.id === undefined || params.id === "") return fail("op:status requires an id");
        const record = manager.status(params.id);
        if (record === undefined) return fail(`no agent ${params.id}`);
        // A settled status just delivered the outcome — its push notice is moot.
        if (record.status === "done" || record.status === "failed") dropSettledNotice(record.id);
        return ok(statusText(record), { op: "status", id: record.id });
      }
      if (params.op === "wait") {
        if (params.id === undefined || params.id === "") return fail("op:wait requires an id");
        if (manager.status(params.id) === undefined) return fail(`no agent ${params.id}`);
        // Block until it settles (or a timeout), then serve exactly what
        // op:status serves — the full result for a settled agent. A caller-
        // supplied timeoutS bounds the block for a recheck (live status on
        // expiry, never an error); junk values fall back to the safety default.
        const timeoutMs =
          params.timeoutS !== undefined && Number.isFinite(params.timeoutS) && params.timeoutS > 0
            ? Math.min(params.timeoutS * 1_000, WAIT_TIMEOUT_MS)
            : WAIT_TIMEOUT_MS;
        const settled = await waitForSettle(manager, params.id, timeoutMs);
        if (settled === undefined) return fail(`no agent ${params.id}`);
        // The model just read this settle — drop its queued push notice.
        dropSettledNotice(settled.id);
        return ok(statusText(settled), { op: "wait", id: settled.id });
      }
      if (params.op === "cancel") {
        if (params.id === undefined || params.id === "") return fail("op:cancel requires an id");
        const record = manager.status(params.id);
        // Refuse an unknown or already-settled id gracefully — a clear error,
        // never a throw and never a silent no-op the model would misread.
        if (record === undefined) return fail(`no agent ${params.id} — nothing to cancel`);
        if (record.status === "done" || record.status === "failed") {
          return fail(`${params.id} already settled (${record.status}) — nothing to cancel`);
        }
        manager.cancel(params.id);
        const discard = record.isolated === true ? "; its worktree is discarded" : "";
        return ok(`cancelling ${params.id} (${record.name}) — it settles as failed${discard}`, {
          op: "cancel",
          id: params.id,
        });
      }
      if (params.op === "send") {
        if (params.id === undefined || params.id === "") return fail("op:send requires an id");
        const text = params.message?.trim() ?? "";
        if (text === "") return fail("op:send requires a message");
        const record = manager.status(params.id);
        if (record === undefined) return fail(`no agent ${params.id} — nothing to send to`);
        if (record.status === "done" || record.status === "failed") {
          return fail(
            `${params.id} already settled (${record.status}) — message not delivered; ` +
              `op:status ${params.id} for its result`,
          );
        }
        // Down the reply-dir channel (NOT stdin — the child's stdin closed at
        // launch). Fail closed: report non-delivery instead of pretending.
        if (!manager.post(params.id, text)) {
          return fail(`${params.id} has no live channel — message not delivered`);
        }
        return ok(
          `sent to ${params.id} (${record.name}) — it reads the note at its next turn ` +
            `(or its next op:ask)`,
          { op: "send", id: params.id },
        );
      }
      if (params.op === "merge" || params.op === "prune") {
        if (params.id === undefined || params.id === "") {
          return fail(`op:${params.op} requires an id`);
        }
        // Snapshot before the merge deletes the record (card name).
        const target = params.op === "merge" ? manager.status(params.id) : undefined;
        const result: MergeResult =
          params.op === "merge" ? await manager.merge(params.id) : await manager.prune(params.id);
        if (!result.ok) return fail(result.reason ?? `op:${params.op} failed`);
        let closeNote = "";
        if (params.op === "merge") {
          // merged / nothing-to-merge card in the transcript.
          emitCard({
            kind: "merged",
            id: params.id,
            name: target?.name ?? params.id,
            noop: result.noop === true,
          });
          // a clean merge that actually landed changes auto-closes the
          // bound ticket from real merge state. A no-op merge (agent changed
          // nothing) never closes — no evidence of work — and a conflict already
          // returned above, so the ticket stays open exactly when it should.
          if (result.noop !== true && target?.ticket !== undefined) {
            closeNote = ` · ${closeTicket(ctx.cwd, target.ticket).note}`;
          }
        }
        const message =
          params.op === "prune"
            ? `pruned ${params.id}'s worktree`
            : result.noop === true
              ? `${params.id} made no changes — nothing to merge (worktree pruned)`
              : `merged ${params.id} into the working tree and pruned its worktree${closeNote}`;
        return ok(message, { op: params.op, id: params.id });
      }
      // defense-in-depth: an explicitly become'd persona without
      // delegate:true must not spawn even if the agent tool is still reachable
      // (the become already dropped it from the active set for non-delegates).
      if (explicitBecome) {
        const activeDef = wiring.loadDefs(ctx.cwd).get(activeAgent);
        if (activeDef === undefined || activeDef.delegate !== true) {
          const tools =
            activeDef === undefined
              ? [...DEFAULT_CHILD_TOOLS]
              : allowedToolsFor(activeDef, activeProfile(ctx.cwd));
          return fail(
            `persona '${activeAgent}' cannot spawn subagents — its tools: ${tools.join(", ")}`,
          );
        }
      }
      if (params.name === undefined || params.name === "") return fail("op:spawn requires a name");
      if (params.task === undefined || params.task === "") return fail("op:spawn requires a task");
      const result = await spawnAgent(
        params.name,
        params.task,
        ctx,
        params.worktree === true,
        params.ticket,
      );
      if (typeof result === "string") return fail(result);
      const where = result.isolated ? `worktree ${result.worktree}` : "the working tree (in place)";
      return ok(`spawned ${result.id} (${result.name}) in ${where}`, {
        op: "spawn",
        id: result.id,
      });
    },
  });

  // `/agents` is a keybind picker. Enter "becomes" the hovered
  // agent (adopts model/effort/persona), `b` spawns it as a background child,
  // `e` opens the hovered agent's editor directly, esc closes. Non-interactive
  // contexts get a text roster + active-agent readout instead.
  pi.registerCommand("agents", {
    description: "Agent roster picker: enter=use · b=bg task · e=edit · esc",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        ctx.ui.notify(
          `active agent: ${activeAgent}\n${rosterTableText(activeProfile(ctx.cwd))}`,
          "info",
        );
        return;
      }
      const rows = buildAgentRows(ctx.cwd, activeAgent);
      // `/agents` mounts as a CENTERED overlay board: a framed
      // card floating over the undisturbed transcript, more room than the
      // anchored strip. The hovered row still drills into a settings pane
      // (model · tools · effort · source), pre-rendered on mount from the merged
      // defs + live registries. The build runs inside the mount factory, so
      // `ctx.ui.theme` is the live theme there (the seam a test's stubbed
      // `ui.custom` never reaches). `framed` drops the inner hint — the frame
      // draws the legend on its bottom rule. On a host without overlay support,
      // `mountBoard` transparently falls back to the anchored mount.
      const action = await mountBoard<AgentAction | undefined>(
        ctx,
        (done) => {
          const defs = loadAllDefs(ctx.cwd);
          const fg: Fg = boundTheme(ctx.ui.theme).fg;
          const details = new Map<string, LineBuilder>();
          for (const row of rows) {
            const def = defs.get(row.value);
            if (def === undefined) continue;
            const input = settingsInputFor(pi, ctx, def);
            // A width-aware builder: the separator rule and the settings pane both
            // lay out to the frame's true inner width, so long values wrap in place
            // rather than being clipped by the outer clampLines.
            details.set(row.value, (w) => [
              fg("dim", rule()(Math.min(SETTINGS_SEP_WIDTH, w))[0] ?? ""),
              ...renderAgentSettings(def, input, fg, w),
            ]);
          }
          return createAgentPicker(rows, getSelectListTheme(), done, details, true);
        },
        { height: "centered", title: "agents", legend: () => [`↑↓ move · ${PICKER_HINT}`] },
      );
      if (action === undefined) return;
      if (action.kind === "use") {
        await useAgent(action.name, ctx);
        return;
      }
      if (action.kind === "edit") {
        // `e` opens the HOVERED agent's editor directly, not the full
        // roster list. Every picker row is a roster role, so the guard passes.
        // the editor can now also toggle the role's tools (buildToolsEditor).
        if (isRoleId(action.name)) {
          await editRole(ctx, activeProfile(ctx.cwd), action.name, buildToolsEditor(pi, ctx));
        }
        return;
      }
      // Centered (runForm), matching the centered `/agents` board it drills in
      // from — escape aborts cleanly (no spawn), same as an empty submission.
      const form = await runForm(
        ctx,
        [{ kind: "input", key: "task", title: `Background task for ${action.name}` }],
        undefined,
        "centered",
      );
      if (form.aborted) return;
      const task = form.values["task"] ?? "";
      if (task.trim() === "") return;
      const result = await spawnAgent(action.name, task.trim(), ctx);
      if (typeof result === "string") ctx.ui.notify(result, "error");
      else ctx.ui.notify(`spawned ${result.id} (${result.name}) — background`, "info");
    },
  });

  // /subagents — live monitor overlay for RUNNING instances (distinct
  // from /agents, which picks roster DEFS). Lists the agents active when it
  // opens, tails each one's activity from its own JSON stream, and aborts a
  // running one with `x`.
  // the live agent monitor opens on a keybind (alt+a) or the `/subagents`
  // command (the non-chord, mobile-reachable path — both hit `openAgentMonitor`).
  // Glance at the belowEditor widget, press alt+a to arrow through every
  // agent this session (running AND finished — including runs a merge/prune
  // already cleared, kept in the session history log) and read any one's full
  // output in a scrollable pane (enter). `x` aborts a runaway; `m`/`p` merge or
  // prune a finished isolated agent straight from the board.
  const openAgentMonitor = async (ctx: ExtensionContext): Promise<void> => {
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    const manager = managerFor(ctx);
    // Everything that ran this session, oldest-first: the live records (running
    // + still-listed finished) unioned with the history log (finished runs that a
    // merge/prune already cleared from the live set). Live wins on id so a row
    // shows its freshest state. This is the recent-history list.
    const byId = new Map<string, AgentRecord>();
    for (const record of manager.history()) byId.set(record.id, record);
    for (const record of manager.list()) byId.set(record.id, record);
    const records = [...byId.values()].toSorted((a, b) => a.startedAt - b.startedAt);
    if (records.length === 0) {
      ctx.ui.notify("no subagents this session", "info");
      return;
    }
    // Resolve each roster def's settings once on open, so the hovered agent's
    // one-line summary (model · effort · tools · source) rides under its detail
    // without re-reading files on every poll tick.
    const defs = loadAllDefs(ctx.cwd);
    const summaries = new Map<string, string>();
    for (const [name, def] of defs) {
      summaries.set(name, agentSettingsSummary(def, settingsInputFor(pi, ctx, def)));
    }
    await ctx.ui.custom<undefined>(
      (tui, theme, _keybindings, done) =>
        boardWithSeparator(
          createDrilldown({
            records,
            // Live record first, else the history-log snapshot — so a row a
            // merge/prune cleared still resolves its detail + final result.
            status: (id) => manager.status(id) ?? manager.historyEntry(id),
            now: () => Date.now(),
            cancel: (id) => manager.cancel(id),
            merge: (id) => manager.merge(id),
            prune: (id) => manager.prune(id),
            settings: (name) => summaries.get(name),
            fg: boundTheme(theme).fg,
            listTheme: getSelectListTheme(),
            requestRender: () => {
              tui.requestRender();
            },
            done,
          }),
        ),
      { overlay: false },
    );
  };
  pi.registerShortcut("alt+a", {
    description:
      "Subagent monitor: read output · merge/prune finished (↑↓ select · enter open · x abort · m merge · p prune)",
    handler: openAgentMonitor,
  });
  // Non-chord path to the same monitor: `alt+a` needs an accessory bar on
  // mobile, so `/subagents` reaches the identical board by a typed command.
  // Both stay live; the command just delegates to `openAgentMonitor`.
  pi.registerCommand("subagents", {
    description:
      "Subagent monitor: read output · merge/prune finished (↑↓ select · enter open · x abort · m merge · p prune)",
    handler: async (_args, ctx) => {
      await openAgentMonitor(ctx);
    },
  });

  // /ultracode session orchestration toggle (directive injection + reset).
  registerUltracode(pi);
}

export default function (pi: ExtensionAPI): void {
  registerSubagents(pi, realWiring);
}
