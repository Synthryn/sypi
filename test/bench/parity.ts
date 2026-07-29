/**
 * test/bench/parity — the frozen post-triage feature set.
 *
 * "Token overhead at feature parity" is measured against THIS list, not against
 * whatever happens to be on disk. Freezing it stops the ratio improving by
 * deletion alone.
 */

/**
 * The freeze contract:
 *
 * 1. A parity run is one where every capability below is present. If any row is
 *    absent from the build under test, the run is not a parity run and its
 *    token ratio may not be reported as one.
 * 2. The ratio (sypi request-prefix overhead vs bare Pi 0.82.1) may improve
 *    only by making listed capabilities cheaper — smaller schemas, dropped
 *    model-facing tools with the capability kept reachable by command, content
 *    folded into core. Never by removing a row.
 * 3. A deliberate later removal must, in the same change, delete its row here,
 *    bump {@link PARITY_REVISION}, and update {@link PARITY_FROZEN_AT} — the
 *    restated list is then explicit in the diff. Ratios computed against
 *    different revisions are never comparable and never graphed on one axis.
 * 4. Only capabilities with `prefix: "default"` cost tokens on every request;
 *    they are the numerator of the overhead ratio. Opt-in and elective rows
 *    are parity-required features whose schema cost is paid only when enabled.
 */
export const PARITY_REVISION = 1;

/** Date this revision of the list was frozen. */
export const PARITY_FROZEN_AT = "2026-07-29";

export interface ParityFeature {
  /** Stable capability slug; survives renames of the carrying module. */
  readonly id: string;
  /** One-line statement of what a user or the model can do. */
  readonly capability: string;
  /** Where the capability lives post-triage: an extension dir name or "core". */
  readonly carrier: string;
  /** Registered model-facing tool name, or null when command/hook/UI-only. */
  readonly tool: string | null;
  /**
   * "default" — schema rides the request prefix on every turn;
   * "opt-in" — registered only when the user enables it;
   * "elective" — registered lazily per user election (MCP servers, site auth);
   * "none" — no model-facing tool.
   */
  readonly prefix: "default" | "opt-in" | "elective" | "none";
}

/**
 * The post-triage feature set: every capability that survived triage as a
 * keep, a merge (capability preserved inside its merge target), or an owner
 * ruling that overturned a kill. Compiled from the recorded triage decisions
 * and the owner's reconciliation of them, then frozen.
 */
export const PARITY_LIST: readonly ParityFeature[] = [
  // Model-facing tools, default-on: the request-prefix numerator.
  {
    id: "edit",
    capability: "content-hash-anchored file edits (the unified edit tool)",
    carrier: "sypi-hashline",
    tool: "edit",
    prefix: "default",
  },
  {
    id: "tasks",
    capability: "markdown task store with board UI",
    carrier: "sypi-tasks",
    tool: "tasks",
    prefix: "default",
  },
  {
    id: "ask",
    capability: "ask the user 1-4 structured questions",
    carrier: "sypi-ask",
    tool: "ask_user",
    prefix: "default",
  },
  {
    id: "subagents",
    capability: "background subagents",
    carrier: "sypi-subagents",
    tool: "agent",
    prefix: "default",
  },
  {
    id: "web",
    capability: "key-free web fetch + search, SSRF-safe",
    carrier: "sypi-web",
    tool: "web",
    prefix: "default",
  },
  {
    id: "swagger",
    capability: "query an OpenAPI spec",
    carrier: "sypi-swagger",
    tool: "swagger",
    prefix: "default",
  },
  {
    id: "memory",
    capability: "local vector memory with token-bounded per-turn recall",
    carrier: "sypi-memory",
    tool: "memory",
    prefix: "default",
  },

  // Model-facing tools, opt-in or elective: parity-required, prefix-free until enabled.
  {
    id: "code-intel",
    capability: "LSP-backed code intelligence",
    carrier: "sypi-code-intel",
    tool: "code_intel",
    prefix: "opt-in",
  },
  {
    id: "mysql",
    capability: "read-only MySQL, prod behind a human unlock",
    carrier: "sypi-mysql",
    tool: "mysql",
    prefix: "opt-in",
  },
  {
    id: "atlassian",
    capability: "Jira + Confluence via zero-config OAuth",
    carrier: "sypi-atlassian",
    tool: "atlassian",
    prefix: "elective",
  },
  {
    id: "mcp",
    capability: "generic MCP client for user-elected servers",
    carrier: "sypi-mcp",
    tool: null,
    prefix: "elective",
  },

  // Capabilities merged into a surviving carrier; each stays individually listed
  // so deleting one inside its carrier still breaks parity visibly.
  {
    id: "plan-draft",
    capability: "editable plan drafted then approved into the task list",
    carrier: "sypi-tasks",
    tool: null,
    prefix: "none",
  },
  {
    id: "goal",
    capability: "one persistent goal with a re-engagement loop",
    carrier: "sypi-tasks",
    tool: null,
    prefix: "none",
  },
  {
    id: "codegraph",
    capability: "heuristic TS/JS dependency index",
    carrier: "sypi-code-intel",
    tool: null,
    prefix: "none",
  },
  {
    id: "auth-visibility",
    capability: "report which providers this machine can reach",
    carrier: "sypi-doctor",
    tool: null,
    prefix: "none",
  },
  {
    id: "cache-audit",
    capability: "prompt-cache stable-prefix audit",
    carrier: "sypi-doctor",
    tool: null,
    prefix: "none",
  },
  {
    id: "token-report",
    capability: "per-session context token deep-dive",
    carrier: "sypi-doctor",
    tool: null,
    prefix: "none",
  },
  {
    id: "digest",
    capability: "recap commits landed since the last session",
    carrier: "sypi-survey",
    tool: null,
    prefix: "none",
  },
  {
    id: "compaction",
    capability: "context pruning, spill, and per-model compaction rules",
    carrier: "sypi-toolresult",
    tool: null,
    prefix: "none",
  },
  {
    id: "kimi-endpoint",
    capability: "Kimi coding-plan endpoint switch with device headers",
    carrier: "core",
    tool: null,
    prefix: "none",
  },
  {
    id: "anthropic-auth",
    capability: "Claude subscription OAuth with first-party identity preserved",
    carrier: "core",
    tool: null,
    prefix: "none",
  },

  // Capabilities kept as commands, hooks, or UI: zero prefix by design.
  {
    id: "checkpoint",
    capability: "shadow-repo snapshots and restore, by command",
    carrier: "sypi-checkpoint",
    tool: null,
    prefix: "none",
  },
  {
    id: "scratch",
    capability: "per-session throwaway workspace via plain file tools",
    carrier: "sypi-scratch",
    tool: null,
    prefix: "none",
  },
  {
    id: "slop",
    capability: "scan repo or diff for AI-slop tells, by command",
    carrier: "sypi-slop",
    tool: null,
    prefix: "none",
  },
  {
    id: "view",
    capability: "render markdown inline, by command",
    carrier: "sypi-view",
    tool: null,
    prefix: "none",
  },
  {
    id: "survey",
    capability: "session-start repo map, capped",
    carrier: "sypi-survey",
    tool: null,
    prefix: "none",
  },
  {
    id: "doctor",
    capability: "read-only health aggregator",
    carrier: "sypi-doctor",
    tool: null,
    prefix: "none",
  },
  {
    id: "sessions",
    capability: "session history, switching, and auto-naming",
    carrier: "sypi-sessions",
    tool: null,
    prefix: "none",
  },
  {
    id: "statusline",
    capability: "themed HUD footer with usage ledger",
    carrier: "sypi-statusline",
    tool: null,
    prefix: "none",
  },
  {
    id: "notify",
    capability: "desktop banner when a long turn ends",
    carrier: "sypi-notify",
    tool: null,
    prefix: "none",
  },
  {
    id: "editor",
    capability: "boxed prompt input",
    carrier: "sypi-editor",
    tool: null,
    prefix: "none",
  },
  {
    id: "queue",
    capability: "type-while-working input queue",
    carrier: "sypi-queue",
    tool: null,
    prefix: "none",
  },
  {
    id: "osc",
    capability: "OSC terminal polish, capability-detected",
    carrier: "sypi-osc",
    tool: null,
    prefix: "none",
  },
  {
    id: "style-rules",
    capability:
      "terse-output style and minimal-solution ladder in the core prompt, profile-switchable",
    carrier: "core",
    tool: null,
    prefix: "none",
  },
  {
    id: "prompt-assembly",
    capability: "declarative system-prompt assembly",
    carrier: "core",
    tool: null,
    prefix: "none",
  },
  {
    id: "rtk-rewrite",
    capability: "bash rewritten through rtk with logged bypass",
    carrier: "sypi-rtk",
    tool: null,
    prefix: "none",
  },
  {
    id: "permissions",
    capability: "conditional command blocking with semantic bash gate",
    carrier: "sypi-permissions",
    tool: null,
    prefix: "none",
  },
  {
    id: "sandbox",
    capability: "macOS seatbelt, observe-first",
    carrier: "sypi-sandbox",
    tool: null,
    prefix: "none",
  },
  {
    id: "redact",
    capability: "mask secret values before the model sees them",
    carrier: "sypi-redact",
    tool: null,
    prefix: "none",
  },
  {
    id: "scope",
    capability: "read-before-edit and blast-radius budget",
    carrier: "sypi-scope",
    tool: null,
    prefix: "none",
  },
  {
    id: "loopguard",
    capability: "loop detector with budget circuit-breaker",
    carrier: "sypi-loopguard",
    tool: null,
    prefix: "none",
  },
  {
    id: "verify",
    capability: "green-lie tripwire re-running the gate on done-claims",
    carrier: "sypi-verify",
    tool: null,
    prefix: "none",
  },
  {
    id: "slashguard",
    capability: "block unknown slash-command typos",
    carrier: "sypi-slashguard",
    tool: null,
    prefix: "none",
  },
  {
    id: "jsonheal",
    capability: "heal malformed tool-argument JSON",
    carrier: "sypi-jsonheal",
    tool: null,
    prefix: "none",
  },
  {
    id: "tool-pair-guard",
    capability: "strip unpaired tool messages",
    carrier: "sypi-tool-pair-guard",
    tool: null,
    prefix: "none",
  },
  {
    id: "toolresult",
    capability: "deterministic tool-result condensers",
    carrier: "sypi-toolresult",
    tool: null,
    prefix: "none",
  },
  {
    id: "bash-timeout",
    capability: "default and max bash timeouts with retry hint",
    carrier: "sypi-bash-timeout",
    tool: null,
    prefix: "none",
  },
  {
    id: "profile",
    capability: "active-context switching and profile editing",
    carrier: "sypi-profile",
    tool: null,
    prefix: "none",
  },
  {
    id: "openrouter",
    capability: "per-model OpenRouter provider pinning",
    carrier: "sypi-openrouter",
    tool: null,
    prefix: "none",
  },
  {
    id: "cc-seed",
    capability: "seed Claude auth from local Claude Code credentials",
    carrier: "sypi-anthropic-billing",
    tool: null,
    prefix: "none",
  },
  {
    id: "minimax-oauth",
    capability: "MiniMax coding-plan OAuth with endpoint switch",
    carrier: "sypi-minimax-oauth",
    tool: null,
    prefix: "none",
  },
  {
    id: "skills",
    capability: "native skills machinery pointed at sypi roots",
    carrier: "sypi-skills",
    tool: null,
    prefix: "none",
  },
  {
    id: "telemetry",
    capability: "durable SQLite metrics, fails open",
    carrier: "sypi-telemetry",
    tool: null,
    prefix: "none",
  },
  {
    id: "caveman",
    capability: "caveman-compress the model's own output",
    carrier: "sypi-caveman",
    tool: null,
    prefix: "none",
  },
  {
    id: "builtin-cards",
    capability: "card rendering for the six built-in tools, no re-registration",
    carrier: "core",
    tool: null,
    prefix: "none",
  },
];

/** Tool names that must ride the prefix for a run to count as a parity run. */
export const PARITY_DEFAULT_TOOLS: readonly string[] = PARITY_LIST.flatMap((f) =>
  f.tool !== null && f.prefix === "default" ? [f.tool] : [],
);

/**
 * Default-prefix parity tools absent from a run's registered tool names.
 * Non-empty means the run is NOT at feature parity and its token ratio must
 * not be reported against this list.
 */
export function missingParityTools(registeredToolNames: readonly string[]): readonly string[] {
  const registered = new Set(registeredToolNames);
  return PARITY_DEFAULT_TOOLS.filter((name) => !registered.has(name));
}
