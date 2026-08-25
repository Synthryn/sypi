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
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ExtensionAPI,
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
  permissionPathMatchesAutoApprove,
  permissionPathWithinCwd,
  recordDenial,
  registerCompatibilityAuthorityDecider,
  runGuard,
  SessionQuarantine,
  setSessionPosture,
  type PermissionQuery,
  type PermissionRule,
  type SimpleCommand,
  PermissionState,
} from "@synthryn/sypi-coding-agent";

import { guardConfigPath } from "./guard.ts";
import { createReplyChannel, type ReplyChannel } from "./channel.ts";
import {
  EDITED_SENTINEL,
  OLD_WORK_GUARD,
  oldSeedBody,
  PRIOR_SEED_HASHES,
  SEED_RULESETS,
  seedBody,
} from "./seeds.ts";
import {
  classifyCommand,
  createPermissionDecider,
  type CommandDecision,
  type PermissionPolicyRuntime,
} from "./policy.ts";

export { queryFromToolCall } from "./policy.ts";
export type { CommandDecision } from "./policy.ts";

// The seed-hash sidecar machinery reads these; tests reach them through the
// package barrel. Keep them on the barrel so the seeds module stays data-only.
export { EDITED_SENTINEL, PRIOR_SEED_HASHES } from "./seeds.ts";

/**
 * How long a subagent child waits on an escalated ask before failing closed
 * (deny). Short enough to not strand the child's tool loop, long enough for the
 * owner to answer a live prompt — a couple of minutes.
 */
const PERM_TIMEOUT_MS = 120_000;
const permissionState = new PermissionState();
const policyRuntime = {
  canonicalCommandText,
  clearAuthorityLedger,
  evaluate,
  hasCorePermissionAuthorityService,
  highRiskEgress,
  isPermissionSecretFile,
  loadLearnedDenies,
  normalize,
  pathMatchesAutoApprove: permissionPathMatchesAutoApprove,
  pathWithinCwd: permissionPathWithinCwd,
  recordDenial,
  runGuard,
  setSessionPosture,
} satisfies PermissionPolicyRuntime;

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

function activeRuleset(cwd: string, projectTrusted = false): string {
  return permissionState.activeRuleset(cwd, projectTrusted);
}

/** Append an "always" decision to the active ruleset (persists across sessions). */
export function persistRule(ruleset: string, rule: PermissionRule): void {
  permissionState.append(ruleset, rule);
}

export function decideCommand(
  rules: readonly PermissionRule[],
  query: PermissionQuery,
  commands: readonly SimpleCommand[],
): CommandDecision {
  return classifyCommand(policyRuntime, rules, query, commands);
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
 * Retires the pre-stance role rulesets, but only when the file is still
 * byte-identical to a known old seed. The personal/work/frontier/economy
 * rulesets are deliberately left untouched forever: a legacy profile may
 * still reference them, and its behavior must stay byte-identical to what
 * the user configured.
 */
function reconcileOldSeeds(): string[] {
  const notices: string[] = [];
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
 * A per-file `.seed-hashes.json` sidecar tracks whether each ruleset is
 * still the bundled seed; a hash mismatch means a user edit, left alone
 * forever. Idempotent, safe every `session_start`.
 */
export function seedRulesets(): string[] {
  const directory = permissionState.directory();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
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

/** Registered name of this policy source; the authority records it on every decision. */
const DECIDER_NAME = "sypi-approvals";
const APPROVAL_POSTURES = ["suggest", "copilot", "autopilot"] as const;

function registeredPosture(api: ExtensionAPI): (typeof APPROVAL_POSTURES)[number] {
  const value = api.readRegistrationScopedSettings("approval")?.["posture"];
  return APPROVAL_POSTURES.includes(value as (typeof APPROVAL_POSTURES)[number])
    ? (value as (typeof APPROVAL_POSTURES)[number])
    : "suggest";
}

export function registerPermissions(api: ExtensionAPI, options?: PermissionsOptions): void {
  // The subagent reply channel: injected in tests, else auto-detected
  // from the channel env marker + reply dir. Present ⇒ this process is a subagent
  // child that can escalate an ask to its owner instead of self-deciding headless.
  const channel = options?.channel ?? autoChannel();

  if (typeof api.registerSettingsRow === "function") {
    api.registerSettingsRow({
      id: "extension-permissions-posture",
      tab: "permissions",
      group: "approval policy",
      label: "approval posture",
      description:
        "choose how broadly safe in-project actions may fast-path; catastrophic and quarantine floors still apply",
      currentValue: () => registeredPosture(api),
      values: [...APPROVAL_POSTURES],
      change: (value, ctx): void => {
        if (!APPROVAL_POSTURES.includes(value as (typeof APPROVAL_POSTURES)[number])) return;
        ctx.updateScopedSettings("approval", (current) => ({ ...current, posture: value }));
      },
    });
  }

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

  const decide = createPermissionDecider({
    channel,
    quarantine,
    activeRuleset,
    loadRules: (ruleset) => permissionState.load(ruleset),
    persistRule,
    runtime: policyRuntime,
  });

  // The authority calls this after the whole `tool_call` chain, on the arguments
  // that will execute, and owns what happens to the answer afterwards. Nothing
  // here can waive a class contract, the subagent ceiling, or the audit record.
  if (!corePermissionPolicy()) {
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

export default function (api: ExtensionAPI): void {
  registerPermissions(api);
}
