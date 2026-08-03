/**
 * Declarative profile field registry. Every profile key starts here.
 */
import { type Static, Type } from "typebox";
import { PROFILE_TAIL_FIELDS } from "./profile-registry-tail.ts";

// Fresh Typebox nodes per call (never a shared reference across many properties).
const optBool = (description: string) => Type.Optional(Type.Boolean({ description }));
const optNum = (description: string) => Type.Optional(Type.Number({ description }));
const optStr = (description: string) => Type.Optional(Type.String({ description }));
const optStrArr = (description: string) =>
  Type.Optional(Type.Array(Type.String(), { description }));
/** A quiet window in local hours (`end` may wrap past midnight), or `false` to disable it. */
const optNight = () =>
  Type.Optional(
    Type.Union([
      Type.Object({ start: Type.Optional(Type.Number()), end: Type.Optional(Type.Number()) }),
      Type.Literal(false),
    ]),
  );

/** On/off gate over a set of names: `enabled` is a whitelist when present, else `disabled` subtracts. */
const gateSchema = (description: string) =>
  Type.Object(
    {
      enabled: optStrArr("whitelist — only these names are on"),
      disabled: optStrArr("blacklist — these names are off, everything else on"),
    },
    { description },
  );

export type ToggleGate = Static<ReturnType<typeof gateSchema>>;

const THRESHOLD_PAIR_SCHEMA = Type.Object({
  warn: optNum("fraction that turns the meter amber"),
  critical: optNum("fraction that turns the meter red"),
});

const userHookSchema = () =>
  Type.Object(
    {
      command: Type.String({ minLength: 1, description: "direct executable name or path" }),
      args: Type.Optional(
        Type.Array(Type.String({ minLength: 1 }), {
          description: "literal arguments passed without a shell",
        }),
      ),
      gate: Type.Optional(
        Type.Union([Type.Literal("blocking"), Type.Literal("advisory")], {
          description: "failure policy (default advisory)",
        }),
      ),
    },
    { description: "one credential-free lifecycle command" },
  );

const userHookList = () => Type.Optional(Type.Array(userHookSchema()));

/**
 * Every field a profile file may set, keyed by name — the one source of truth
 * both profile schemas and the {@link Profile} type derive from. A field
 * declared here is documented, editor-completed, and typed by that single act.
 */
export const PROFILE_FIELDS = {
  description: optStr(
    "one line saying who this profile is for; shown beside its name in the picker",
  ),
  extensions: Type.Optional(gateSchema("which extensions load")),
  permissions: optStr("permission ruleset name (sypi/permissions/<name>.jsonl)"),
  mcp: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), {
      description: "MCP server configs active under this profile",
    }),
  ),
  model: optStr('preferred model, e.g. "anthropic/claude-..."'),
  catalog: Type.Optional(
    Type.Object(
      {
        source: optStr(
          'which model catalogs are consulted: "bundled" (the shipped snapshot and your own definitions, offline), "index" (also the published model index, as last refreshed), or "models-dev" (also the models.dev index, as last refreshed)',
        ),
      },
      { description: "where model ids are resolved from" },
    ),
  ),
  theme: optStr('TUI theme applied at session start (HUD; default "maple")'),
  skills: Type.Optional(gateSchema("which skills are discoverable")),
  subagentPreset: optStr("subagent preset name; overrides the stored preset when set"),
  effort: optStr("default thinking level; a live /effort choice wins over it"),
  bashTimeout: Type.Optional(
    Type.Object(
      {
        defaultMs: optNum("timeout applied to a bash call that sets none"),
        maxMs: optNum("hard ceiling; a larger requested timeout is capped to this"),
      },
      { description: "bash timeout tunables (sypi-bash-timeout)" },
    ),
  ),
  bash: Type.Optional(
    Type.Object(
      {
        minimizeOutput: optBool(
          "summarize recognized verbose bash output and retain raw output (default off)",
        ),
      },
      { description: "bash result minimization (coding-agent)" },
    ),
  ),
  compaction: Type.Optional(
    Type.Object(
      {
        autoCompact: optBool("auto-compact as context nears the model's cut point"),
        promote: optBool("try an authenticated larger-context model before automatic compaction"),
        truncateToolResults: optBool("smart-prune stale or oversized tool output"),
        threshold: optNum("context fraction that triggers compaction"),
        maxToolResultChars: optNum("per-tool-result character cap before truncation"),
        segments: optBool("segments recovery mode: per-segment markdown + summary pointers"),
      },
      { description: "compaction tunables" },
    ),
  ),
  read: Type.Optional(
    Type.Object(
      {
        structuralSummaryThreshold: optNum(
          "line count at which a file read requests a structural summary",
        ),
      },
      { description: "read-tool structural summary threshold (coding-agent)" },
    ),
  ),
  memory: Type.Optional(
    Type.Object(
      {
        reSearch: optBool("re-run memory search after a compaction"),
        autoCapture: optBool("grow the store from transcript facts"),
        dream: optBool("gated consolidation pass over the store"),
        localEmbedder: Type.Optional(
          Type.Union(
            [
              Type.Boolean(),
              Type.Object({
                module: optStr("module id of the embedder to import"),
                footprintMb: optNum("resident footprint to budget for, in MiB"),
              }),
            ],
            {
              description:
                "offline local embedder: true for the defaults, or the module and footprint to use; absent or too large for free memory falls back to fastembed",
            },
          ),
        ),
      },
      { description: "memory tunables (sypi-memory)" },
    ),
  ),
  rtk: Type.Optional(
    Type.Object(
      {
        bypassPrefix: optStr("prefix that skips the rewrite"),
        binary: optStr("proxy binary to invoke"),
      },
      { description: "shell-proxy tunables (sypi-rtk)" },
    ),
  ),
  statusline: Type.Optional(
    Type.Object(
      {
        tempo: optBool("tokens-per-second readout"),
        latency: optBool("time-to-first-token readout"),
        usageLimit: optBool("subscription usage meter"),
        contextMeter: optBool("context-window meter"),
        follow: optBool("follow the active file"),
        egress: optBool("outbound-request counter"),
        order: Type.Optional(
          Type.Array(
            Type.Union([
              Type.Literal("blocked"),
              Type.Literal("model"),
              Type.Literal("context"),
              Type.Literal("usageLimit"),
              Type.Literal("tps"),
              Type.Literal("follow"),
              Type.Literal("branch"),
              Type.Literal("profile"),
              Type.Literal("agent"),
              Type.Literal("agentsPill"),
              Type.Literal("cost"),
              Type.Literal("cache"),
              Type.Literal("tokens"),
              Type.Literal("latency"),
              Type.Literal("egress"),
              Type.Literal("usage"),
              Type.Literal("elapsed"),
              Type.Literal("tempo"),
              Type.Literal("goal"),
              Type.Literal("dir"),
            ]),
            {
              description:
                "statusline segment order (whitelist; unlisted segments hide, absent = built-in order); keep in sync with hud-render STATUSLINE_SEGMENT_IDS",
            },
          ),
        ),
        thresholds: Type.Optional(
          Type.Object(
            {
              usage: Type.Optional(THRESHOLD_PAIR_SCHEMA),
              context: Type.Optional(THRESHOLD_PAIR_SCHEMA),
            },
            { description: "warn/critical fractions per meter" },
          ),
        ),
      },
      { description: "statusline display toggles (HUD); all off by default" },
    ),
  ),
  usageLedger: Type.Optional(
    Type.Object(
      {
        windows: optStrArr("window names to surface; empty or absent surfaces every window seen"),
        warn: optNum("utilization percent that turns a window amber (default 75)"),
        critical: optNum("utilization percent that turns a window red (default 90)"),
        freshnessMs: optNum("age in ms past which a reading counts as stale (default 600000)"),
      },
      { description: "subscription usage-window ledger tunables (core/usage-ledger)" },
    ),
  ),
  inclean: Type.Optional(
    Type.Object(
      { filler: optBool("compress filler words out of your input (default on)") },
      { description: "input cleaning (sypi-inclean); ANSI-strip is always on" },
    ),
  ),
  style: Type.Optional(
    Type.Object(
      {
        terseOutput: optBool("terse-prose rule in the system prompt (default on)"),
        minimalSolution: optBool("smallest-change rule in the system prompt (default on)"),
      },
      {
        description:
          "standing style rules appended to every system prompt, subagents included; each is independent and on unless set to false",
      },
    ),
  ),
  hooks: Type.Optional(
    Type.Object(
      {
        tool_execution_start: userHookList(),
        tool_execution_end: userHookList(),
        input: userHookList(),
        session_start: userHookList(),
        session_shutdown: userHookList(),
        agent_end: userHookList(),
        session_before_compact: userHookList(),
        session_compact: userHookList(),
      },
      { description: "direct lifecycle commands (sypi user hooks)" },
    ),
  ),
  verify: Type.Optional(
    Type.Object(
      {
        greenLie: optBool("trip when a success claim contradicts a non-zero exit"),
        doneGate: optBool("re-run the gate before accepting a done-claim"),
        receipt: optBool("emit a proof-not-prose verification receipt"),
        testOnNonzero: optBool("run tests when a command exits non-zero"),
        testOnNonzeroMode: optStr(
          'when the mid-work gate fires: "every-dirty-turn" (default) or "done-claim"',
        ),
        citations: optBool("flag file:line citations that no longer point at a real line"),
        diagnosticsOnEdit: optBool("surface language diagnostics after an edit"),
        night: optNight(),
        gateTimeoutMs: optNum("ceiling on one gate run"),
        rateLimitMs: optNum("minimum gap between two nags"),
        debounceMs: optNum("quiet gap after an edit before the mid-work gate runs; 0 disables it"),
      },
      { description: "deterministic done-claim guards (sypi-verify)" },
    ),
  ),
  scratch: Type.Optional(
    Type.Object(
      { ttlDays: optNum("days a session's scratch dir survives (default 7)") },
      { description: "scratch workspace (sypi-scratch)" },
    ),
  ),
  notepad: Type.Optional(
    Type.Object(
      {
        enabled: optBool("persist a session-local work note near the usage threshold (default on)"),
        threshold: Type.Optional(
          Type.Number({
            minimum: 0,
            maximum: 1,
            description: "remaining-token fraction that triggers the work note (default 0.1)",
          }),
        ),
      },
      { description: "low-usage session work note (sypi core)" },
    ),
  ),
  ext: Type.Optional(
    Type.Object(
      {
        transpileCacheMb: optNum(
          "megabytes of transpiled extension modules kept on disk (default 32); 0 keeps everything",
        ),
      },
      { description: "optional extensions (sypi-ext)" },
    ),
  ),
  outclean: Type.Optional(
    Type.Object(
      { prose: optBool("rewrite the finished assistant message terser (default off)") },
      { description: "output cleaning (sypi-outclean); code and tool arguments never touched" },
    ),
  ),
  loopguard: Type.Optional(
    Type.Object(
      {
        budgetUsd: optNum("session API-spend cap in USD; off unless set"),
        window: optNum("recent tool calls the loop detector remembers (default 12)"),
        repeatLimit: optNum("repeats of one call within the window that block it (default 3)"),
      },
      { description: "loop and spend guards (sypi-loopguard)" },
    ),
  ),
  drift: Type.Optional(
    Type.Object(
      {
        classifier: optBool("LLM drift classifier (opt-in)"),
        detour: optBool("detour detector (default on)"),
        detourThreshold: optNum("edits away from the goal before a detour trips"),
        night: optNight(),
        rateLimitMs: optNum("minimum gap between two nags"),
        classifierTimeoutMs: optNum("ceiling on one classifier call"),
      },
      { description: "drift and thrash detection (sypi-drift)" },
    ),
  ),
  scope: Type.Optional(
    Type.Object(
      {
        readBeforeEdit: optBool("require a read before an edit"),
        scopeGuard: optBool("flag edits outside the stated task scope"),
        blastRadius: optBool("flag an unusually wide change"),
        maxFiles: optNum("files one change may touch before it trips"),
        maxLines: optNum("lines one change may touch before it trips"),
        night: optNight(),
        rateLimitMs: optNum("minimum gap between two nags"),
      },
      { description: "scope and blast-radius guard (sypi-scope)" },
    ),
  ),
  playbook: Type.Optional(
    Type.Object(
      { enabled: optBool("inject matching playbooks (opt-in)") },
      { description: "playbook injection (sypi-playbook)" },
    ),
  ),
  plan: Type.Optional(
    Type.Object(
      { minSteps: optNum("minimum recommended steps in a draft plan (default 3)") },
      { description: "plan drafting (sypi-plan)" },
    ),
  ),
  cacheaudit: Type.Optional(
    Type.Object(
      { auto: optBool("passive cache-efficiency scan (default off)") },
      { description: "automatic prompt-cache audit" },
    ),
  ),
  approval: Type.Optional(
    Type.Object(
      {
        posture: optStr("approval posture (default suggest)"),
        autoApprove: optStrArr("tool names approved without a prompt"),
      },
      { description: "approval ergonomics (sypi-permissions)" },
    ),
  ),
  sandbox: Type.Optional(
    Type.Object(
      {
        mode: optStr("sandbox mode"),
        approval: optStr("what an escape attempt does"),
        trustedFolders: optStrArr("paths writable from inside the sandbox"),
      },
      { description: "macOS seatbelt sandbox (sypi-sandbox); no-op off-macOS" },
    ),
  ),
  osc: Type.Optional(
    Type.Object(
      {
        hyperlinks: optBool("emit OSC 8 hyperlinks"),
        marks: optBool("emit OSC 133 prompt marks"),
        progress: optBool("emit OSC 9;4 progress"),
      },
      { description: "terminal OSC escapes (sypi-osc); all off by default" },
    ),
  ),
  codegraph: Type.Optional(
    Type.Object(
      { autoIndex: optBool("build the index at session start rather than lazily (default off)") },
      { description: "native code graph (sypi-codegraph)" },
    ),
  ),
  web: Type.Optional(
    Type.Object(
      {
        fetchBackend: optStr("fetch backend name"),
        searchBackend: optStr("pin search to one backend name"),
        searchChain: optStrArr("ordered search backends; first with results wins"),
        searxngUrl: optStr("SearXNG instance URL"),
        cookieReuse: optBool("reuse browser cookies for fetches"),
      },
      { description: "web access backends (sypi-web); by name, never credentials" },
    ),
  ),
  tracker: Type.Optional(
    Type.Object(
      {
        backend: optStr('issue-tracker backend name (default "github")'),
        repo: optStr("repository the backend targets, e.g. owner/name; default: the cwd's repo"),
        readOnly: optBool("refuse write ops (default on)"),
      },
      {
        description:
          "issue-tracker backend selection (sypi-tracker); names only, never credentials",
      },
    ),
  ),
  codeIntel: Type.Optional(
    Type.Object(
      { servers: Type.Optional(Type.Record(Type.String(), Type.String())) },
      { description: "LSP launch command per language (sypi-code-intel); env vars override" },
    ),
  ),
  debug: Type.Optional(
    Type.Object(
      { jsAdapter: optStr("JS debug adapter binary") },
      { description: "debug adapters (sypi-debug)" },
    ),
  ),
  providers: Type.Optional(
    Type.Object(
      {
        minimax: Type.Optional(Type.Object({ host: optStr("API host") })),
        kimi: Type.Optional(Type.Object({ home: optStr("API home") })),
        google: Type.Optional(
          Type.Object({
            geminiCliVersion: optStr("pin the CLI version reported in the identity headers"),
            antigravityVersion: optStr("pin the editor version reported in the identity headers"),
            project: optStr("Cloud Code Assist project id, when the account requires one"),
          }),
        ),
      },
      { description: "non-secret provider config; keys and tokens stay in the credential store" },
    ),
  ),
  openrouter: Type.Optional(
    Type.Object(
      { pins: Type.Optional(Type.Record(Type.String(), Type.String())) },
      { description: "upstream pins, model -> provider slug (sypi-openrouter)" },
    ),
  ),
  subagents: Type.Optional(
    Type.Record(
      Type.String(),
      Type.Object({ model: optStr("model override"), effort: optStr("effort override") }),
      { description: "per-role subagent overrides; roster defs stay in agents/*.md" },
    ),
  ),
  survey: Type.Optional(
    Type.Object(
      {
        enabled: optBool("run the session-start repo survey (default on)"),
        tokenCap: optNum("hard cap on injected survey tokens"),
      },
      { description: "session-start repo survey (sypi-survey)" },
    ),
  ),
  ui: Type.Optional(
    Type.Object(
      {
        motion: optStr('animation level: "full" (default), "reduced", or "none"'),
        density: optStr('rows a turn spends: "carded" (default, framed), "compact", or "dense"'),
        abortReach: optStr(
          'how far esc stops work: "session" (default, includes detached background work) or "foreground"',
        ),
      },
      { description: "interface behaviour shared by every surface" },
    ),
  ),
  budget: Type.Optional(
    Type.Object(
      {
        prefixTokens: optNum("worst-case tokens the sealed prefix may spend at session start"),
        conversationTokens: optNum("worst-case tokens the live conversation window may hold"),
        reserveOutputTokens: optNum("tokens held back from the window for the model's reply"),
        appendTokens: optNum("resident tokens available to optional context additions"),
        announce: optBool("surface a receipt when a prefix-invalidation event fires"),
        announceCache: optStr(
          'which cache states are surfaced as they happen: "changes" (default), "always", or "never"',
        ),
        values: Type.Optional(
          Type.Record(Type.String(), Type.Number(), {
            description: "per-source value overrides for prefix ranking, keyed by source id",
          }),
        ),
        families: Type.Optional(
          Type.Record(Type.String(), Type.String(), {
            description:
              'tokenizer family per model, keyed by a model-id substring: "claude", "o200k", or "cl100k"',
          }),
        ),
        cacheBreakpoints: optNum("cache breakpoints the provider allows per request"),
        compactAtPressure: optNum(
          "window fill, 0-1, at which the cumulative budget asks for compaction",
        ),
        autoCompact: optBool(
          "open the compaction release valve automatically when the window fills",
        ),
      },
      { description: "preflight token budgeting (sypi-budget)" },
    ),
  ),
  commands: Type.Optional(
    Type.Object(
      {
        hidden: optStrArr("commands hidden from the slash menu, autocomplete, and the model"),
        disabled: optStrArr("commands that remain listed but refuse until removed from this field"),
        rename: Type.Optional(
          Type.Record(Type.String(), Type.String(), {
            description: "registered command name -> the single name it is invoked by instead",
          }),
        ),
        alias: Type.Optional(
          Type.Record(Type.String(), Type.String(), {
            description:
              "extra name -> the command it resolves to; many aliases may point at one command",
          }),
        ),
      },
      { description: "per-command visibility and naming" },
    ),
  ),
  sessions: Type.Optional(
    Type.Object(
      { nameMax: optNum("longest auto-set session name (default 60)") },
      { description: "session auto-naming (sypi-sessions)" },
    ),
  ),
  checkpoint: Type.Optional(
    Type.Object(
      {
        listLimit: optNum("recent checkpoints addressable by list index (default 20)"),
        reviewDiffLines: optNum("line budget for a model-facing branch diff (default 400)"),
        execOutputClamp: optNum("characters kept from failed shadow-git output (default 500)"),
      },
      { description: "checkpoint history and branch review (sypi-checkpoint)" },
    ),
  ),
  toolresult: Type.Optional(
    Type.Object(
      {
        condenserMinTokens: optNum(
          "token size below which a verbose JSON result is left verbatim (default 400)",
        ),
        searchMinTokens: optNum(
          "token size below which a grep result is left verbatim (default 400)",
        ),
        webMinTokens: optNum("token size below which web output is left verbatim (default 800)"),
        mysqlKeepRows: optNum("rows kept when a big mysql result is trimmed (default 20)"),
        mcpHeadLines: optNum(
          "leading lines kept when non-JSON MCP output is collapsed (default 25)",
        ),
        mcpTailLines: optNum(
          "trailing lines kept when non-JSON MCP output is collapsed (default 5)",
        ),
        hardResultBytes: optNum("hard byte ceiling on one tool result's text (default 131072)"),
        hardDetailsBytes: optNum(
          "hard byte ceiling on one result's structured details (default 16384)",
        ),
      },
      { description: "coding-agent tool-result policy thresholds" },
    ),
  ),
  swagger: Type.Optional(
    Type.Object(
      {
        maxBytes: optNum("byte cap on a fetched spec download (default 8388608)"),
        defaultLimit: optNum("list-endpoints page size when no limit is passed (default 50)"),
        maxLimit: optNum("largest list-endpoints page size a call may request (default 200)"),
        maxDepth: optNum("nesting depth a detail op renders before eliding (default 8)"),
      },
      { description: "OpenAPI query tunables (sypi-swagger)" },
    ),
  ),
  netpeek: Type.Optional(
    Type.Object(
      {
        maxEntries: optNum("captured requests kept in the ring buffer (default 500)"),
        listLimit: optNum("rows op:list shows when no limit is passed (default 50)"),
        timeoutMs: optNum("ceiling on one CDP command in ms (default 10000)"),
      },
      { description: "browser network capture (sypi-netpeek)" },
    ),
  ),
  slop: Type.Optional(
    Type.Object(
      {
        gitTimeoutMs: optNum("ceiling on one git enumeration in ms (default 5000)"),
        maxDirExpansionFiles: optNum(
          "files one directory paths entry may expand to (default 2000)",
        ),
      },
      { description: "slop scan tunables (sypi-slop)" },
    ),
  ),
  ...PROFILE_TAIL_FIELDS,
} as const;

export const STRICT_FIELDS = [
  "extensions",
  "permissions",
  "mcp",
  "model",
  "theme",
  "skills",
  "subagentPreset",
  "effort",
  "bashTimeout",
  "compaction",
  "memory",
  "rtk",
  "inclean",
] as const;
