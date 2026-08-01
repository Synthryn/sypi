/**
 * sypi-core/profile — the profile kernel: one field registry, both schemas
 * derived from it, and the resolution order every subsystem reads through.
 * Profiles are one JSON file each under `sypi/profiles/`; the active name
 * lives in `state.json`, and a project may pin or layer its own from
 * `.sypi/`. See {@link resolveProfile} for the precedence. No god-extension.
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { join } from "node:path";
import { type Static, Type } from "typebox";
import { Check, Errors } from "typebox/value";
import { projectOverrideDir, statePath, stateDir } from "./paths.ts";

// mtime-keyed read cache, shared by readProfile here and loadRuleset in perm-client.

/** One cache slot: the parsed value and its file identity. */
export interface MtimeEntry<V> {
  mtimeMs: number;
  ctimeMs?: number;
  size: number;
  value: V;
}

/**
 * Read + parse a file through an mtime-keyed cache; `parse` runs only when
 * (mtime, ctime, size) changed. A stat/read/parse failure drops the entry and
 * passes its error to `fallback`.
 */
export function readFileMtimeCached<V>(
  cache: Map<string, MtimeEntry<V>>,
  path: string,
  parse: (raw: string) => V,
  fallback: (error: unknown) => V,
): V {
  let mtimeMs: number;
  let ctimeMs: number;
  let size: number;
  try {
    const stat = statSync(path);
    mtimeMs = stat.mtimeMs;
    ctimeMs = stat.ctimeMs;
    size = stat.size;
  } catch (error) {
    cache.delete(path);
    return fallback(error);
  }
  const hit = cache.get(path);
  if (
    hit !== undefined &&
    hit.mtimeMs === mtimeMs &&
    hit.ctimeMs === ctimeMs &&
    hit.size === size
  ) {
    return hit.value;
  }
  let value: V;
  try {
    value = parse(readFileSync(path, "utf8"));
  } catch (error) {
    cache.delete(path);
    return fallback(error);
  }
  cache.set(path, { mtimeMs, ctimeMs, size, value });
  return value;
}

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
const PROFILE_FIELDS = {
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
  theme: optStr('TUI theme applied at session start (sypi-statusline; default "maple")'),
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
      { description: "statusline display toggles (sypi-statusline); all off by default" },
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
      { description: "prompt-cache audit (sypi-cacheaudit)" },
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
  digest: Type.Optional(
    Type.Object(
      {
        gitTimeoutMs: optNum("ceiling on one git query in ms (default 2000)"),
        maxShown: optNum("commits the recap lists before folding the rest (default 10)"),
        subjectMax: optNum("characters of a commit subject shown before truncation (default 72)"),
      },
      { description: "since-last-session commit recap (sypi-digest)" },
    ),
  ),
  goal: Type.Optional(
    Type.Object(
      {
        maxContinuations: optNum(
          "continuations before a never-cleared goal stops re-engaging (default 50)",
        ),
        maxOutputTokens: optNum(
          "output tokens since goal-write before re-engagement stops (default 400000)",
        ),
      },
      { description: "goal continuation backstops (sypi-goal)" },
    ),
  ),
  astEdit: Type.Optional(
    Type.Object(
      { sgTimeoutMs: optNum("ceiling in ms on one ast-grep run (default 120000)") },
      { description: "structural search and rewrite (sypi-ast-edit)" },
    ),
  ),
  view: Type.Optional(
    Type.Object(
      { maxMdFiles: optNum("markdown files the /md picker lists at most (default 500)") },
      { description: "inline markdown rendering (sypi-view)" },
    ),
  ),
  promptGuidelines: optBool("append the standing prompt guidelines (default on)"),
  promptDocs: optBool("point the model at the bundled documentation (default off)"),
} as const;

/**
 * Fields the loader validates strictly: a wrong shape here rejects the whole
 * profile, so only long-settled blocks belong. Every other field is read
 * per-key by its owner (see {@link readExtConfig}) and passes through
 * untouched, so one mistyped subkey can never zero out a profile.
 */
const STRICT_FIELDS = [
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

/**
 * A per-key coercer/validator: returns the accepted value, or `undefined` to
 * reject it (→ the key's default + one warning).
 */
export type ConfigCoercer<V> = (raw: unknown) => V | undefined;

/** A coercer per field of a config `T` — every key of the defaults is covered. */
export type ConfigCoercers<T> = {
  readonly [K in keyof T]: ConfigCoercer<T[K]>;
};

export interface ReadExtConfigOptions {
  /**
   * Fired at most once per (scope, key) per session when a present value is
   * rejected. Wire to `ctx.ui.notify(message, "warning")`.
   */
  onBadKey?: (message: string, key: string) => void;
  /**
   * Namespace for the warn-dedupe and the message prefix — pass the block name
   * (e.g. "verify"). Keeps two extensions' same-named keys (both have `night`)
   * from cross-suppressing each other's one-shot warning.
   */
  scope?: string;
}

/** Keys already warned about this session, so a persistently-bad value nags once. */
const warnedConfigKeys = new Set<string>();

/** Drop the once-per-session config-warn dedupe (tests). */
export function resetExtConfigWarnings(): void {
  warnedConfigKeys.clear();
}

/** Render a rejected value for the warning without ever throwing (bigint/circular safe). */
function describeBadValue(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function warnBadKey(raw: unknown, key: string, options: ReadExtConfigOptions | undefined): void {
  if (options?.onBadKey === undefined) return;
  const scope = options.scope ?? "";
  const dedupe = `${scope}::${key}`;
  if (warnedConfigKeys.has(dedupe)) return; // one notice per key per session
  warnedConfigKeys.add(dedupe);
  const where = scope === "" ? key : `${scope}.${key}`;
  options.onBadKey(
    `profile setting "${where}" is invalid (got ${describeBadValue(raw)}) — using the default`,
    key,
  );
}

/**
 * Read a per-extension profile config block defensively, one key at a time:
 * absent takes the default silently, a rejected value takes the default and
 * fires `onBadKey` once. Per-key so one bad subfield can't discard the rest.
 */
export function readExtConfig<T extends object>(
  block: unknown,
  coercers: ConfigCoercers<T>,
  defaults: T,
  options?: ReadExtConfigOptions,
): T {
  const record =
    typeof block === "object" && block !== null ? (block as Record<string, unknown>) : undefined;
  const defaultsRecord = defaults as Record<string, unknown>;
  const coercersRecord = coercers as Record<string, ConfigCoercer<unknown>>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(defaultsRecord)) {
    const fallback = defaultsRecord[key];
    const raw = record?.[key];
    if (raw === undefined) {
      out[key] = fallback; // absent — the default, silently (not a mistype)
      continue;
    }
    const coerced = coercersRecord[key]?.(raw);
    if (coerced === undefined) {
      warnBadKey(raw, key, options); // present but rejected — default + one warn
      out[key] = fallback;
      continue;
    }
    out[key] = coerced;
  }
  return out as T;
}

/** URL an editor resolves the profile `$schema` from (the committed schema on the default branch). */
export const PROFILE_SCHEMA_URL =
  "https://raw.githubusercontent.com/jardo5/sypi/master/profile.schema.json";

/**
 * The whole profile file, permissive: unknown keys pass so a profile written
 * for a newer build still loads. Serialized verbatim to `profile.schema.json`
 * for editor autocomplete and value-type hints.
 */
export const PROFILE_DOC_SCHEMA = Type.Object(PROFILE_FIELDS, {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: PROFILE_SCHEMA_URL,
  title: "sypi profile",
  description:
    "A sypi profile (sypi/profiles/<name>.json). Permissive: unknown keys are allowed; this schema drives editor autocomplete and value-type hints, not enforcement.",
  additionalProperties: true,
});

/** The subset {@link readProfile} enforces at load, picked from the one schema above. */
const PROFILE_BODY_SCHEMA = Type.Pick(PROFILE_DOC_SCHEMA, STRICT_FIELDS);

/**
 * A profile: its file name plus every field the schema declares. Derived, so a
 * field cannot exist in one of the two and be missing from the other.
 */
export type Profile = { name: string } & Static<typeof PROFILE_DOC_SCHEMA>;

// ── diagnostics ──────────────────────────────────────────────────────────────

/**
 * What a diagnostic is about. `invalid` and `unreadable` mean the profile did
 * not load; `unknown` is advisory — the key is carried through untouched so a
 * profile written for a newer build still works.
 */
export type ProfileIssue = "invalid" | "unknown" | "unreadable";

/** Which layer of {@link resolveProfile} the file belongs to. */
export type ProfileLayer = "profile" | "project";

/** One thing wrong with a profile file, named down to the field. */
export interface ProfileDiagnostic {
  /** Dotted path to the offending key; empty when the whole file is the problem. */
  readonly path: string;
  readonly issue: ProfileIssue;
  /** Why it was rejected, in the words the reader gets. */
  readonly reason: string;
  readonly layer: ProfileLayer;
}

/** A profile read: the loaded profile when it validated, plus everything wrong with the file. */
export interface ProfileReport {
  readonly profile: Profile | undefined;
  readonly diagnostics: readonly ProfileDiagnostic[];
}

/** Keys a profile file may carry that are not settings: the editor pointer and its own name. */
const NON_FIELD_KEYS = new Set(["$schema", "name"]);

/** JSON-pointer instance path (`/a/b`) to the dotted path a user typed (`a.b`). */
function pointerToPath(pointer: string): string {
  return pointer.split("/").filter(Boolean).join(".");
}

/**
 * Strict-schema violations, one per offending key. A union reports one error
 * per branch plus an `anyOf` summary; the summary is the only one describing
 * the field rather than a branch it was never meant to match, so it wins.
 */
function invalidFieldDiagnostics(body: unknown, layer: ProfileLayer): ProfileDiagnostic[] {
  const byPath = new Map<string, string>();
  for (const error of Errors(PROFILE_BODY_SCHEMA, body)) {
    const path = pointerToPath(error.instancePath);
    if (error.keyword === "anyOf" || !byPath.has(path)) byPath.set(path, error.message);
  }
  return [...byPath].map(([path, reason]) => ({ path, issue: "invalid", reason, layer }) as const);
}

/**
 * Keys the registry does not declare, at the top level and one level into each
 * declared block — the depth the registry itself describes. A block that is a
 * free-form record has no declared keys, so it is not descended into.
 */
function unknownKeyDiagnostics(
  body: Record<string, unknown>,
  layer: ProfileLayer,
): ProfileDiagnostic[] {
  const reason = "not a known setting";
  const found: ProfileDiagnostic[] = [];
  for (const [key, value] of Object.entries(body)) {
    if (NON_FIELD_KEYS.has(key)) continue;
    const declared = asNode(PROFILE_FIELDS[key as keyof typeof PROFILE_FIELDS]);
    if (declared === undefined) {
      found.push({ path: key, issue: "unknown", reason, layer });
      continue;
    }
    const properties = blockProperties(declared);
    if (properties === undefined || !isPlainObject(value)) continue;
    for (const leaf of Object.keys(value)) {
      if (!(leaf in properties)) {
        found.push({ path: `${key}.${leaf}`, issue: "unknown", reason, layer });
      }
    }
  }
  return found;
}

/**
 * Everything wrong with an already-parsed profile body: rejected values first,
 * then unrecognized keys. Both are reported even when the profile fails to
 * load, so one pass over a hand-edited file lists every fix it needs.
 */
export function profileDiagnostics(body: unknown, layer: ProfileLayer): ProfileDiagnostic[] {
  if (!isPlainObject(body)) {
    return [{ path: "", issue: "unreadable", reason: "expected a JSON object", layer }];
  }
  const invalid = Check(PROFILE_BODY_SCHEMA, body) ? [] : invalidFieldDiagnostics(body, layer);
  return [...invalid, ...unknownKeyDiagnostics(body, layer)];
}

/** One diagnostic as a line a user can act on: where, what is wrong, then what to do. */
export function describeProfileDiagnostic(diagnostic: ProfileDiagnostic): string {
  const where = diagnostic.layer === "project" ? "project override " : "";
  switch (diagnostic.issue) {
    case "unreadable":
      return `${where}${diagnostic.reason} - repair the file, or delete it to re-seed`;
    case "unknown":
      return `${where}"${diagnostic.path}" ${diagnostic.reason} - check the spelling or remove it`;
    default:
      return `${where}"${diagnostic.path}" ${diagnostic.reason} - correct the value`;
  }
}

// ── field catalog ────────────────────────────────────────────────────────────

/** How a field is edited. `opaque` = a record/union/nested shape only the JSON can express. */
export type ProfileFieldKind = "boolean" | "number" | "string" | "stringList" | "opaque";

/** One editable field, derived from the registry so a new field needs no second edit. */
export interface ProfileField {
  /** Dotted path into the profile body, e.g. `compaction.autoCompact`. */
  readonly path: string;
  /** Top-level registry key this field lives under. */
  readonly block: string;
  /** Leaf name within the block (equal to `block` for a top-level scalar). */
  readonly leaf: string;
  readonly kind: ProfileFieldKind;
  readonly description: string;
}

/** A Typebox node as the catalog walk sees it — plain JSON Schema keywords only. */
interface SchemaNode {
  readonly type?: unknown;
  readonly description?: unknown;
  readonly properties?: unknown;
  readonly items?: unknown;
}

function asNode(value: unknown): SchemaNode | undefined {
  return isPlainObject(value) ? (value as SchemaNode) : undefined;
}

/** A block the catalog descends into: an object with declared properties (not a Record). */
function blockProperties(node: SchemaNode): Record<string, unknown> | undefined {
  if (node.type !== "object" || !isPlainObject(node.properties)) return undefined;
  return node.properties;
}

function fieldKind(node: SchemaNode): ProfileFieldKind {
  switch (node.type) {
    case "boolean":
      return "boolean";
    case "number":
      return "number";
    case "string":
      return "string";
    case "array":
      return asNode(node.items)?.type === "string" ? "stringList" : "opaque";
    default:
      return "opaque";
  }
}

function describe(node: SchemaNode): string {
  return typeof node.description === "string" ? node.description : "";
}

function catalogEntry(block: string, leaf: string, node: SchemaNode): ProfileField {
  return {
    path: block === leaf ? block : `${block}.${leaf}`,
    block,
    leaf,
    kind: fieldKind(node),
    description: describe(node),
  };
}

/**
 * Every field the registry declares, flattened to at most `block.leaf`. Profile
 * blocks nest one object below the top by design, so a deeper shape stays
 * `opaque` and is edited in the JSON rather than mis-rendered as a scalar.
 */
export function profileFieldCatalog(): ProfileField[] {
  const fields: ProfileField[] = [];
  for (const [block, raw] of Object.entries(PROFILE_FIELDS)) {
    const node = asNode(raw);
    if (node === undefined) continue;
    const properties = blockProperties(node);
    if (properties === undefined) {
      fields.push(catalogEntry(block, block, node));
      continue;
    }
    for (const [leaf, child] of Object.entries(properties)) {
      const childNode = asNode(child);
      if (childNode !== undefined) fields.push(catalogEntry(block, leaf, childNode));
    }
  }
  return fields;
}

/** One-line summary of a block, for the block picker: how many of its fields are set. */
export function blockDescription(block: string): string {
  const node = asNode(PROFILE_FIELDS[block as keyof typeof PROFILE_FIELDS]);
  return node === undefined ? "" : describe(node);
}

/** Read a catalog field's current value (`undefined` when unset). */
export function getProfileField(profile: Profile, path: string): unknown {
  const [block, leaf] = path.split(".");
  if (block === undefined) return undefined;
  const top = (profile as Record<string, unknown>)[block];
  if (leaf === undefined) return top;
  return isPlainObject(top) ? top[leaf] : undefined;
}

/**
 * Return `profile` with one catalog field set, or cleared when `value` is
 * `undefined`. Clearing the last key of a block drops the block too, so an
 * emptied block never lingers as `{}` in the file.
 */
export function setProfileField(profile: Profile, path: string, value: unknown): Profile {
  const [block, leaf] = path.split(".");
  if (block === undefined) return profile;
  const next: Record<string, unknown> = { ...profile };
  if (leaf === undefined) {
    if (value === undefined) delete next[block];
    else next[block] = value;
    return next as Profile;
  }
  const current = next[block];
  const body: Record<string, unknown> = isPlainObject(current) ? { ...current } : {};
  if (value === undefined) delete body[leaf];
  else body[leaf] = value;
  if (Object.keys(body).length === 0) delete next[block];
  else next[block] = body;
  return next as Profile;
}

export interface SypiState {
  activeProfile?: string;
  /** Misc cross-session switches (cached versions, flags). */
  cache?: Record<string, unknown>;
}

export const DEFAULT_PROFILE = "personal";
const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

function isProfileName(value: unknown): value is string {
  return typeof value === "string" && PROFILE_NAME_PATTERN.test(value);
}

function requireProfileName(value: string): string {
  if (!isProfileName(value)) throw new Error(`invalid profile name ${JSON.stringify(value)}`);
  return value;
}

/**
 * Last-known-good state, kept in memory. A transient or mid-write read
 * returns this instead of `{}`, so a blank state never masquerades as
 * "no active profile" and drives a silent reset to default.
 */
let lastGoodState: SypiState | undefined;
let cachedStatePath: string | undefined;

/** mtime-keyed cache of the last valid state.json parse (single slot; path-guarded). */
let stateCache: MtimeEntry<SypiState> | undefined;

/** mtime-keyed cache of profile reads, keyed by profile file path. */
const profileCache = new Map<string, MtimeEntry<ProfileReport>>();

/** mtime-keyed cache of project `.sypi/profile` pins, keyed by pin file path. */
const pinCache = new Map<string, MtimeEntry<string>>();

function syncStateCache(path: string): void {
  if (path !== cachedStatePath) {
    cachedStatePath = path;
    lastGoodState = undefined;
    stateCache = undefined;
  }
}

/**
 * Read `sypi/state.json`. A genuine first run yields empty state; a
 * transient or corrupt read reuses the last-known-good instead.
 */
export function readState(): SypiState {
  const path = statePath();
  syncStateCache(path);
  let mtimeMs: number;
  let size: number;
  try {
    const stat = statSync(path);
    mtimeMs = stat.mtimeMs;
    size = stat.size;
  } catch {
    // Absent (first run) or a transient stat error — the last good, else empty.
    return lastGoodState ?? {};
  }
  // Unchanged file: serve the cached parse without a read (the hot path).
  if (stateCache !== undefined && stateCache.mtimeMs === mtimeMs && stateCache.size === size) {
    return stateCache.value;
  }
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    // A transient read error — the last good, else empty.
    return lastGoodState ?? {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      lastGoodState = parsed as SypiState;
      stateCache = { mtimeMs, size, value: lastGoodState };
      return lastGoodState;
    }
  } catch {
    // Present but unparseable — a partial write caught mid-truncate by another
    // process. Keep the last good rather than resetting to default.
  }
  return lastGoodState ?? {};
}

/**
 * Shallow-merge a patch into `sypi/state.json`, written atomically (temp
 * file + rename) so a concurrent reader never observes a truncated file.
 */
export function writeState(patch: Partial<SypiState>): SypiState {
  stateDir("."); // ensure sypi home exists
  const path = statePath();
  const next = { ...readState(), ...patch };
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, path);
  cachedStatePath = path;
  lastGoodState = next;
  // The rename changed the file's mtime; drop the cached slot so the next read
  // re-stats and re-parses the just-written file rather than serving a stale hit.
  stateCache = undefined;
  return next;
}

/** Resolve the active profile name; trusted projects may supply a local pin. */
export function activeProfile(cwd?: string, trusted = false): string {
  if (trusted && cwd !== undefined) {
    const override = projectOverrideDir(cwd);
    if (override !== undefined) {
      const pin = join(override, "profile");
      // Missing pin → statSync throws → fallback "" (an absent pin is not a pin).
      const name = readFileMtimeCached(
        pinCache,
        pin,
        (raw) => raw.trim(),
        () => "",
      );
      if (isProfileName(name)) return name;
    }
  }
  const active = readState().activeProfile;
  return isProfileName(active) ? active : DEFAULT_PROFILE;
}

export function profilePath(name: string): string {
  const validName = requireProfileName(name);
  return join(stateDir("profiles"), `${validName}.json`);
}

export function listProfiles(): string[] {
  const dir = stateDir("profiles");
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -5))
      .filter(isProfileName)
      .toSorted();
  } catch {
    return [];
  }
}

/** Parse + validate one profile's raw JSON into the profile and its diagnostics. */
function parseProfile(name: string, raw: string): ProfileReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unparseable";
    const diagnostic = { path: "", issue: "unreadable", reason, layer: "profile" } as const;
    return { profile: undefined, diagnostics: [diagnostic] };
  }
  const diagnostics = profileDiagnostics(parsed, "profile");
  if (!isPlainObject(parsed) || diagnostics.some((entry) => entry.issue !== "unknown")) {
    return { profile: undefined, diagnostics };
  }
  // `$schema` is an editor annotation, not profile data — drop it on read so
  // it never leaks into the Profile object (writeProfile re-seeds it).
  const body: Record<string, unknown> = { ...parsed };
  delete body["$schema"];
  return { profile: { name, ...(body as Omit<Profile, "name">) }, diagnostics };
}

/** The report for one profile: an absent file is empty rather than diagnosed. */
export function readProfileReport(name: string): ProfileReport {
  if (!isProfileName(name)) return { profile: undefined, diagnostics: [] };
  // mtime-cached, so a hand-edited file is re-diagnosed exactly once per edit.
  return readFileMtimeCached(
    profileCache,
    profilePath(name),
    (raw) => parseProfile(name, raw),
    () => ({ profile: undefined, diagnostics: [] }),
  );
}

/**
 * Read one profile; undefined when the file is missing or fails validation.
 * {@link readProfileReport} says which field failed and why.
 */
export function readProfile(name: string): Profile | undefined {
  return readProfileReport(name).profile;
}

/** Write a profile file, seeding the editor `$schema` pointer at the top. */
export function writeProfile(profile: Profile): void {
  const { name, ...body } = profile;
  // Re-seed the canonical `$schema` first so an editor picks it up; drop any
  // inbound pointer (a round-tripped profile may carry a stale one).
  const rest: Record<string, unknown> = { ...body };
  delete rest["$schema"];
  const withSchema = { $schema: PROFILE_SCHEMA_URL, ...rest };
  const path = profilePath(name);
  writeFileSync(path, `${JSON.stringify(withSchema, null, 2)}\n`);
  // Drop the cached parse so an immediate readProfile reflects this write even if
  // the new mtime collides with the cached one (same-millisecond rewrite).
  profileCache.delete(path);
}

/** File a project may drop in its override dir to layer fields over the active profile. */
const PROJECT_OVERRIDE_FILE = "profile.json";

/** One project override read: the body when it validated, plus what was wrong with it. */
interface OverrideRead {
  readonly body: Record<string, unknown> | undefined;
  readonly diagnostics: readonly ProfileDiagnostic[];
}

/** mtime-keyed cache of project profile overrides, keyed by override file path. */
const overrideCache = new Map<string, MtimeEntry<OverrideRead>>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Merge one layer over another: a block present on both merges key by key, any
 * other value (scalar, array, gate list) is replaced outright. One level deep
 * is the whole shape — profile blocks nest at most one object below the top,
 * and a partially-merged array would be a worse answer than a replaced one.
 */
function mergeLayer(
  base: Record<string, unknown>,
  over: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const current = out[key];
    out[key] = isPlainObject(current) && isPlainObject(value) ? { ...current, ...value } : value;
  }
  return out;
}

/**
 * Read a project's `.sypi/profile.json`. Absent, unparseable, or failing the
 * same strict gate a profile file faces → undefined, and the global profile
 * stands alone rather than the session dying on a repo's typo.
 */
function readProjectOverride(cwd: string): OverrideRead {
  const empty: OverrideRead = { body: undefined, diagnostics: [] };
  const dir = projectOverrideDir(cwd);
  if (dir === undefined) return empty;
  return readFileMtimeCached(
    overrideCache,
    join(dir, PROJECT_OVERRIDE_FILE),
    (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unparseable";
        const diagnostic = { path: "", issue: "unreadable", reason, layer: "project" } as const;
        return { body: undefined, diagnostics: [diagnostic] };
      }
      const diagnostics = profileDiagnostics(parsed, "project");
      const usable =
        isPlainObject(parsed) && !diagnostics.some((one) => one.issue !== "unknown")
          ? parsed
          : undefined;
      return { body: usable, diagnostics };
    },
    () => empty,
  );
}

/**
 * Everything wrong with the layers {@link resolveProfile} just read, profile
 * file first. Empty means both layers are clean or absent.
 */
export function resolvedProfileDiagnostics(cwd?: string, trusted = false): ProfileDiagnostic[] {
  const own = readProfileReport(activeProfile(cwd, trusted)).diagnostics;
  const project = !trusted || cwd === undefined ? [] : readProjectOverride(cwd).diagnostics;
  return [...own, ...project];
}

/**
 * The active profile resolved through its layers, later wins:
 *
 * 1. bundled defaults — seeded into the global file on first run, never
 *    clobbering a user edit; anything still unset falls to a code default
 * 2. global state — `<state>/profiles/<name>.json`, the profile the user edits
 * 3. project override — `<cwd>/.sypi/profile.json`, honored only after the
 *    caller confirms project trust, merged block by block over layer 2
 *
 * A trusted project's `.sypi/profile` pin beats `state.json`, which beats
 * `personal`. Calls are untrusted by default and resolve global layers only.
 */
export function resolveProfile(cwd?: string, trusted = false): Profile | undefined {
  const name = activeProfile(cwd, trusted);
  const global = readProfile(name);
  const override = !trusted || cwd === undefined ? undefined : readProjectOverride(cwd).body;
  if (override === undefined) return global;
  const merged = mergeLayer({ ...global }, override);
  delete merged["$schema"];
  delete merged["name"]; // the file names the profile; a layer never renames it
  return { name, ...(merged as Omit<Profile, "name">) };
}

/** Layer responsible for one value shown by the profile editor. */
export type ProfileValueSource = "profile" | "project" | "default";

/** One effective profile value together with the layer that supplied it. */
export interface ResolvedProfileField {
  readonly value: unknown;
  readonly source: ProfileValueSource;
}

export interface ResolveProfileFieldOptions {
  readonly cwd?: string;
  readonly trusted?: boolean;
  readonly defaultValue?: unknown;
}

/**
 * Resolve one editor field without hiding whether it came from the named
 * profile, the active trusted-project layer, or its domain default.
 */
export function resolveProfileField(
  name: string,
  path: string,
  options: ResolveProfileFieldOptions = {},
): ResolvedProfileField {
  const own = readProfile(name);
  const ownValue = own === undefined ? undefined : getProfileField(own, path);
  const trusted = options.trusted ?? false;
  const isActive = name === activeProfile(options.cwd, trusted);
  if (isActive && trusted && options.cwd !== undefined) {
    const override = readProjectOverride(options.cwd).body;
    const projectValue =
      override === undefined ? undefined : getProfileField({ name, ...override } as Profile, path);
    if (projectValue !== undefined) {
      const effective = resolveProfile(options.cwd, true);
      return {
        value: effective === undefined ? projectValue : getProfileField(effective, path),
        source: "project",
      };
    }
  }
  if (ownValue !== undefined) return { value: ownValue, source: "profile" };
  return { value: options.defaultValue, source: "default" };
}

/** Does a gate allow a name? Default (no gate / empty gate): yes. */
export function gateAllows(gate: ToggleGate | undefined, name: string): boolean {
  if (gate === undefined) return true;
  if (gate.enabled !== undefined) return gate.enabled.includes(name);
  if (gate.disabled !== undefined) return !gate.disabled.includes(name);
  return true;
}

/**
 * Return a gate with `name` explicitly turned on or off, preserving the gate's
 * mode: a whitelist gate edits `enabled`, otherwise `disabled` is edited.
 */
export function setGateEntry(
  gate: ToggleGate | undefined,
  name: string,
  enabled: boolean,
): ToggleGate {
  if (gate?.enabled !== undefined) {
    const next = enabled
      ? [...new Set([...gate.enabled, name])].toSorted()
      : gate.enabled.filter((entry) => entry !== name);
    return { ...gate, enabled: next };
  }
  const disabled = new Set(gate?.disabled ?? []);
  if (enabled) disabled.delete(name);
  else disabled.add(name);
  return { ...gate, disabled: [...disabled].toSorted() };
}

/** Is an extension enabled under the resolved profile? Default: yes. */
export function isEnabled(extension: string, cwd?: string, trusted = false): boolean {
  return gateAllows(resolveProfile(cwd, trusted)?.extensions, extension);
}

/** Permission ruleset name for a profile (the loose `personal` ruleset when unset). */
export function rulesetFor(profile: Profile | undefined): string {
  return profile?.permissions ?? "personal";
}

/** Whether input filler-compress is on for a profile (sypi-inclean; default ON — off only when explicitly false). */
export function incleanFillerEnabled(profile: Profile | undefined): boolean {
  return profile?.inclean?.filler !== false;
}

/** Whether memory auto-capture is on for a profile (sypi-memory; default OFF). */
export function memoryAutoCaptureEnabled(profile: Profile | undefined): boolean {
  return profile?.memory?.autoCapture === true;
}

/** Whether memory dream consolidation is on for a profile (sypi-memory; default OFF). */
export function memoryDreamEnabled(profile: Profile | undefined): boolean {
  return profile?.memory?.dream === true;
}

/** Whether the terse-prose style rule is in the prompt (default ON — off only when explicitly false). */
export function terseOutputEnabled(profile: Profile | undefined): boolean {
  return profile?.style?.terseOutput !== false;
}

/** Whether the smallest-change style rule is in the prompt (default ON — off only when explicitly false). */
export function minimalSolutionEnabled(profile: Profile | undefined): boolean {
  return profile?.style?.minimalSolution !== false;
}

/** The profile's raw animation level, for `motionLevel` to coerce (env still wins). */
export function motionSetting(profile: Profile | undefined): string | undefined {
  return profile?.ui?.motion;
}

/** The profile's raw transcript density, for `densityLevel` to coerce (env still wins). */
export function densitySetting(profile: Profile | undefined): string | undefined {
  return profile?.ui?.density;
}

/** How far esc's abort reaches; anything but an explicit "foreground" is session-wide. */
export function abortReachSetting(profile: Profile | undefined): "session" | "foreground" {
  return profile?.ui?.abortReach === "foreground" ? "foreground" : "session";
}

/** Switch the active profile (validates the profile file exists). */
export function setActiveProfile(name: string): void {
  if (!existsSync(profilePath(name))) {
    throw new Error(`profile "${name}" does not exist at ${profilePath(name)}`);
  }
  writeState({ activeProfile: name });
  notifyProfileChange(name);
}

type ProfileListener = (name: string) => void;
const listeners = new Set<ProfileListener>();
let watcher: FSWatcher | undefined;
let lastSeen: string | undefined;

function notifyProfileChange(name: string): void {
  if (name === lastSeen) return;
  lastSeen = name;
  for (const listener of listeners) listener(name);
}

/** Close and drop the state.json watcher; in-process notifications still work. */
function stopWatching(): void {
  try {
    watcher?.close();
  } catch {
    // closing an already-broken watcher is best-effort
  }
  watcher = undefined;
}

/** Tear down the watcher, listeners, and cached state/name (tests). */
export function resetProfileWatch(): void {
  stopWatching();
  listeners.clear();
  lastSeen = undefined;
  lastGoodState = undefined;
  cachedStatePath = undefined;
  stateCache = undefined;
  profileCache.clear();
  pinCache.clear();
  overrideCache.clear();
}

/** The live state.json watcher, if armed (tests). */
export function currentProfileWatcher(): FSWatcher | undefined {
  return watcher;
}

/**
 * Subscribe to profile switches: in-process fires synchronously, external
 * writes are picked up via fs.watch. Returns an unsubscribe function.
 */
export function onProfileChange(listener: ProfileListener): () => void {
  listeners.add(listener);
  lastSeen ??= activeProfile();
  if (watcher === undefined) {
    stateDir(".");
    try {
      watcher = watch(statePath(), () => {
        notifyProfileChange(activeProfile());
      });
      // A watch error (state.json replaced/removed on some platforms) would
      // throw uncaught without this listener; drop the watcher and degrade to
      // in-process notifications instead of crashing. A later subscribe re-arms.
      watcher.on("error", stopWatching);
      watcher.unref();
    } catch {
      // state.json may not exist yet; in-process notifications still work
    }
  }
  return () => {
    listeners.delete(listener);
  };
}
