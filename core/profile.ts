/**
 * jardopi-core/profile — active-profile resolution (P1-P4).
 *
 * Profiles are maximal, one JSON file each, under `jardopi/profiles/`. The
 * active profile name lives in `jardopi/state.json` (last-used wins across
 * restarts; `personal` on first run). A project can pin its own profile via a
 * `.pi/jardopi/profile` file. There is no god-extension: every extension
 * self-reads through this module.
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
import { Type } from "typebox";
import { Check } from "typebox/value";
import { projectOverrideDir, statePath, stateDir } from "./paths.ts";

// ---------------------------------------------------------------------------
// mtime-keyed read cache (shared by readProfile here + loadRuleset in
// perm-client). These files are read on every tool_call / config lookup (61+
// sites); re-reading + re-parsing each time is the P2 hot path. The parsed
// value is cached keyed by the file's (mtimeMs, size): an unchanged file is
// served from memory WITHOUT a read or parse, while ANY on-disk change — a
// hand-edit or an atomic write-then-rename — bumps the key and forces a fresh
// read on the next call, so a user edit always takes immediately and a stale
// value is never served after the file changes. A missing/unreadable/corrupt
// file drops the entry and returns the caller's `fallback`, exactly as the
// un-cached code did (fail-closed semantics preserved by the caller's parse).
// ---------------------------------------------------------------------------

/** One cache slot: the parsed value and the file identity (mtime + size) it came from. */
export interface MtimeEntry<V> {
  mtimeMs: number;
  size: number;
  value: V;
}

/**
 * Read + parse a file through an mtime-keyed cache. `parse` runs only on first
 * read or after the file's (mtime, size) changes; otherwise the cached value is
 * returned with no `readFileSync`. A stat/read/parse failure drops the entry and
 * returns `fallback()` — preserving the un-cached fallback behavior exactly.
 */
export function readFileMtimeCached<V>(
  cache: Map<string, MtimeEntry<V>>,
  path: string,
  parse: (raw: string) => V,
  fallback: () => V,
): V {
  let mtimeMs: number;
  let size: number;
  try {
    const stat = statSync(path);
    mtimeMs = stat.mtimeMs;
    size = stat.size;
  } catch {
    cache.delete(path);
    return fallback();
  }
  const hit = cache.get(path);
  if (hit !== undefined && hit.mtimeMs === mtimeMs && hit.size === size) return hit.value;
  let value: V;
  try {
    value = parse(readFileSync(path, "utf8"));
  } catch {
    cache.delete(path);
    return fallback();
  }
  cache.set(path, { mtimeMs, size, value });
  return value;
}

/** On/off gate over a set of names: `enabled` is a whitelist when present, else `disabled` subtracts. */
export interface ToggleGate {
  enabled?: string[];
  disabled?: string[];
}

export interface Profile {
  name: string;
  /** Extension gating: `enabled` acts as a whitelist when present, else `disabled` subtracts. */
  extensions?: ToggleGate;
  /** Permission ruleset name (jardopi/permissions/<name>.jsonl). */
  permissions?: string;
  /** MCP server configs active under this profile. */
  mcp?: Record<string, unknown>;
  /** Prompt preset name. */
  prompt?: string;
  /** Preferred model, e.g. "anthropic/claude-...". */
  model?: string;
  /** TUI theme name applied at session start (jardopi-statusline; default "maple"). */
  theme?: string;
  /** Skill gating (jardopi-skills), same semantics as `extensions`. */
  skills?: ToggleGate;
  /** Subagent preset name (jardopi-subagents; overrides the stored preset when set). */
  subagentPreset?: string;
  /** Default thinking level (jardopi-effort; a live /effort choice wins over it). */
  effort?: string;
  /** Bash timeout tunables (jardopi-bash-timeout; unset fields fall back to its code defaults). */
  bashTimeout?: { defaultMs?: number; maxMs?: number };
  /** Compaction tunables (jardopi-compaction; unset fields fall back to its code defaults). */
  compaction?: {
    autoCompact?: boolean;
    truncateToolResults?: boolean;
    threshold?: number;
    emergencyThreshold?: number;
    maxToolResultChars?: number;
    breakerMaxAttempts?: number;
    breakerWindowMs?: number;
    /** Segments recovery mode: write per-segment markdown + summary pointers, off by default. */
    segments?: boolean;
  };
  /**
   * Memory tunables (jardopi-memory). `reSearch` = post-compaction re-search,
   * off by default. `autoCapture` = boundary fact extractor that grows
   * the store from the transcript via a cheap LLM, off by default.
   * `dream` = gated consolidation pass that dedupes/reorganizes the grown store,
   * off by default.
   */
  memory?: {
    reSearch?: boolean;
    autoCapture?: boolean;
    dream?: boolean;
    /** Optional local embedder (jardopi-memory); off by default -> fastembed. */
    localEmbedder?: { module?: string; footprintBytes?: number };
  };
  /** rtk proxy tunables (jardopi-rtk; unset fields fall back to its code defaults). */
  rtk?: { bypassPrefix?: string; binary?: string };
  /** Statusline display toggles (jardopi-statusline); all off by default. */
  statusline?: {
    tempo?: boolean;
    latency?: boolean;
    usageLimit?: boolean;
    contextMeter?: boolean;
    follow?: boolean;
    egress?: boolean;
    thresholds?: {
      usage?: { warn?: number; critical?: number };
      context?: { warn?: number; critical?: number };
    };
  };
  /** Input-cleaning tunables (jardopi-inclean; ANSI-strip is always on, this gates filler-compress, default on). */
  inclean?: { filler?: boolean };
  /** Prompt-cache break attribution (jardopi-anthropic-billing; off unless explicitly true). */
  cacheAttribution?: boolean;
  /**
   * Extension config blocks declared here as the typed source of truth.
   * Every field is optional; an extension may still read its block defensively.
   */
  verify?: {
    greenLie?: boolean;
    doneGate?: boolean;
    receipt?: boolean;
    testOnNonzero?: boolean;
    citations?: boolean;
    diagnosticsOnEdit?: boolean;
    night?: { start?: number; end?: number };
    gateTimeoutMs?: number;
    rateLimitMs?: number;
  };
  /** Scratch workspace TTL in days (jardopi-scratch; default 7). */
  scratch?: { ttlDays?: number };
  /** Caveman output compression (jardopi-caveman; off by default). */
  caveman?: { output?: boolean };
  /** Session API-spend cap in USD (jardopi-loopguard; off unless set). */
  loopguard?: { budgetUsd?: number };
  /** Drift/thrash detector (jardopi-drift; classifier opt-in, detour on). */
  drift?: {
    classifier?: boolean;
    detour?: boolean;
    detourThreshold?: number;
    night?: { start?: number; end?: number };
    rateLimitMs?: number;
    classifierTimeoutMs?: number;
  };
  /** Scope/blast-radius guard (jardopi-scope). */
  scope?: {
    readBeforeEdit?: boolean;
    scopeGuard?: boolean;
    blastRadius?: boolean;
    maxFiles?: number;
    maxLines?: number;
    night?: { start?: number; end?: number };
    rateLimitMs?: number;
  };
  /** Playbook injection (jardopi-playbook; opt-in). */
  playbook?: { enabled?: boolean };
  /** Turn-end notification (jardopi-notify; on by default, ntfy push off). */
  notify?: {
    enabled?: boolean;
    minSeconds?: number;
    ntfy?: {
      enabled?: boolean;
      server?: string;
      topic?: string;
      token?: string;
      priority?: number;
    };
  };
  /** Plan drafting (jardopi-plan; minimum recommended steps, default 3). */
  plan?: { minSteps?: number };
  /** Prompt-cache audit (jardopi-cacheaudit; passive scan off by default). */
  cacheaudit?: { auto?: boolean };
  /** Approval ergonomics (jardopi-permissions; posture default suggest). */
  approval?: { posture?: string; autoApprove?: string[] };
  /** macOS seatbelt sandbox (jardopi-sandbox; opt-in, no-op off-macOS). */
  sandbox?: { mode?: string; approval?: string; trustedFolders?: string[] };
  /** Type-while-working queue (jardopi-queue): armed flag (default off), two-lane
   *  steer default (steer|followUp, default steer), watchdog force-flush delay. */
  queue?: { enabled?: boolean; defaultLane?: string; watchdogMs?: number };
  /** Terminal OSC escapes (jardopi-osc; all off by default). */
  osc?: { hyperlinks?: boolean; marks?: boolean; progress?: boolean };
  /** Native code graph (jardopi-codegraph); autoIndex builds/refreshes the index
   *  in the background on session_start instead of only lazily on first tool
   *  call (default off). */
  codegraph?: { autoIndex?: boolean };
  /** Web access backends (jardopi-web; by name, never credentials). */
  web?: {
    fetchBackend?: string;
    searchBackend?: string;
    searxngUrl?: string;
    cookieReuse?: boolean;
  };
  /** Atlassian access (jardopi-atlassian; read-only by default). */
  atlassian?: { readOnly?: boolean; legacy3lo?: boolean };
  /** LSP launch commands per language (jardopi-code-intel; env vars override). */
  codeIntel?: { servers?: Record<string, string> };
  /** JS debug adapter binary (jardopi-debug; env JARDOPI_JS_DEBUG overrides). */
  debug?: { jsAdapter?: string };
  /** Anthropic URL-rewrite mode (jardopi-anthropic-billing). */
  anthropic?: { rewriteMode?: string };
  /** Non-secret provider config (jardopi-*-oauth); keys/tokens stay in the credential store. */
  providers?: {
    xai?: { clientId?: string };
    minimax?: { host?: string };
    kimi?: { home?: string };
  };
  /** OpenRouter upstream pins, model -> provider slug (jardopi-openrouter). */
  openrouter?: { pins?: Record<string, string> };
  /** MySQL budget + connection allowlist (jardopi-mysql); passwords stay in the keyring. */
  mysql?: { costBudgetRows?: number; connections?: string[] };
  /** Subagent per-role overrides (jardopi-subagents); roster defs stay in agents/*.md. */
  subagents?: Record<string, { model?: string; effort?: string }>;
}

const GATE_SCHEMA = Type.Object({
  enabled: Type.Optional(Type.Array(Type.String())),
  disabled: Type.Optional(Type.Array(Type.String())),
});

const BASH_TIMEOUT_SCHEMA = Type.Object({
  defaultMs: Type.Optional(Type.Number()),
  maxMs: Type.Optional(Type.Number()),
});

const COMPACTION_SCHEMA = Type.Object({
  autoCompact: Type.Optional(Type.Boolean()),
  truncateToolResults: Type.Optional(Type.Boolean()),
  threshold: Type.Optional(Type.Number()),
  emergencyThreshold: Type.Optional(Type.Number()),
  maxToolResultChars: Type.Optional(Type.Number()),
  breakerMaxAttempts: Type.Optional(Type.Number()),
  breakerWindowMs: Type.Optional(Type.Number()),
  segments: Type.Optional(Type.Boolean()),
});

const MEMORY_SCHEMA = Type.Object({
  reSearch: Type.Optional(Type.Boolean()),
  autoCapture: Type.Optional(Type.Boolean()),
  dream: Type.Optional(Type.Boolean()),
});

const RTK_SCHEMA = Type.Object({
  bypassPrefix: Type.Optional(Type.String()),
  binary: Type.Optional(Type.String()),
});

const THRESHOLD_PAIR_SCHEMA = Type.Object({
  warn: Type.Optional(Type.Number()),
  critical: Type.Optional(Type.Number()),
});

/**
 * Every statusline key (tempo + the enhancement pack + thresholds), declared so
 * the editor `$schema` autocompletes them and flags a mistyped value. Used by
 * `PROFILE_DOC_SCHEMA` only — deliberately NOT by the strict runtime
 * `PROFILE_BODY_SCHEMA`, so a bad value degrades that key alone (the extension
 * reads the block defensively) instead of invalidating the whole profile.
 */
const STATUSLINE_SCHEMA = Type.Object({
  tempo: Type.Optional(Type.Boolean()),
  latency: Type.Optional(Type.Boolean()),
  usageLimit: Type.Optional(Type.Boolean()),
  contextMeter: Type.Optional(Type.Boolean()),
  follow: Type.Optional(Type.Boolean()),
  egress: Type.Optional(Type.Boolean()),
  thresholds: Type.Optional(
    Type.Object({
      usage: Type.Optional(THRESHOLD_PAIR_SCHEMA),
      context: Type.Optional(THRESHOLD_PAIR_SCHEMA),
    }),
  ),
});

const INCLEAN_SCHEMA = Type.Object({
  filler: Type.Optional(Type.Boolean()),
});

/**
 * Everything in a profile file except `name` (which is the filename). Unknown
 * extra keys are allowed (forward-compatible); a known key with the wrong
 * shape makes the whole profile invalid.
 *
 * Note: the newer per-extension config blocks (verify/scratch/caveman/drift/
 * scope/playbook/notify/plan/cacheaudit/approval/sandbox/queue/osc/web/atlassian/
 * loopguard/statusline) are typed on the `Profile` interface above (the
 * source-of-truth shape) but intentionally NOT re-listed in this runtime gate:
 * each of those extensions reads its block DEFENSIVELY and coerces a mistyped
 * value, so validating them strictly here would let one bad subfield invalidate
 * the whole profile — the opposite of fault isolation (a `statusline` typo used
 * to zero the whole profile, theme included). Editor-side validation belongs in
 * a generated `$schema`, not this runtime `Check`.
 */
const PROFILE_BODY_SCHEMA = Type.Object({
  extensions: Type.Optional(GATE_SCHEMA),
  permissions: Type.Optional(Type.String()),
  mcp: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  prompt: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()),
  theme: Type.Optional(Type.String()),
  skills: Type.Optional(GATE_SCHEMA),
  subagentPreset: Type.Optional(Type.String()),
  effort: Type.Optional(Type.String()),
  bashTimeout: Type.Optional(BASH_TIMEOUT_SCHEMA),
  compaction: Type.Optional(COMPACTION_SCHEMA),
  memory: Type.Optional(MEMORY_SCHEMA),
  rtk: Type.Optional(RTK_SCHEMA),
  inclean: Type.Optional(INCLEAN_SCHEMA),
  cacheAttribution: Type.Optional(Type.Boolean()),
});

// ---------------------------------------------------------------------------
// Defensive per-key config read with warn-on-bad.
//
// Every per-extension block is read DEFENSIVELY (never in the strict Check
// above), so a mistyped subfield can't invalidate the whole profile. This shared
// helper adds the one behavior each extension used to lack: when a PRESENT value
// is rejected it falls back to that key's default AND warns the user once, so a
// mistyped setting is never silently ignored (Jarod's hard requirement).
// ---------------------------------------------------------------------------

/**
 * A per-key coercer/validator: given the raw (present) value for one config key,
 * return the accepted value, or `undefined` to reject it (→ the key's default +
 * one warning). Wrap an existing Typebox schema in one line:
 * `(raw) => Check(SCHEMA, raw) ? (raw as V) : undefined`.
 */
export type ConfigCoercer<V> = (raw: unknown) => V | undefined;

/** A coercer per field of a config `T` — every key of the defaults is covered. */
export type ConfigCoercers<T> = {
  readonly [K in keyof T]: ConfigCoercer<T[K]>;
};

/** Options for {@link readExtConfig}. */
export interface ReadExtConfigOptions {
  /**
   * Fired at most once per (scope, key) per session when a PRESENT value is
   * rejected. Wire it to `ctx.ui.notify(message, "warning")` so a user who
   * mistyped a setting is told, instead of silently sitting on the default and
   * wondering why the change did nothing. `message` already names the offending
   * key and its bad value; `key` is the bare field for callers that format their own.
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
 * Read a per-extension profile config block defensively, one key at a time.
 *
 * For every field named in `defaults`: an absent (or JSON-`null`-becomes-present)
 * key is handled by its coercer. An absent value takes the default silently — the
 * user simply hasn't set it. A PRESENT value the coercer rejects takes the default
 * AND fires `onBadKey` once per session, so a mistyped setting is surfaced rather
 * than silently ignored. Never throws: a non-object `block` yields the full defaults.
 *
 * Deliberately per-key, not a whole-block Typebox `Check`: one bad subfield must
 * not discard the user's other valid settings. This is the fault isolation the
 * strict `PROFILE_BODY_SCHEMA` preserves by omitting these blocks; wrapping an
 * extension's existing defensive read here gets the warn-on-bad behavior for free.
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

// ---------------------------------------------------------------------------
// Editor `$schema` — a DOCUMENTATION schema, separate from the strict
// runtime `PROFILE_BODY_SCHEMA` above. It covers every profile block, including
// the per-extension ones the strict Check deliberately omits, and is permissive
// (`additionalProperties: true`, every field optional) so it NEVER rejects a
// profile: it exists only to drive editor autocomplete and value-type hints (a
// boolean field typed as a string IS flagged; an unknown key is not). Generate
// the committed `profile.schema.json` from it via `npm run gen:schema`.
// ---------------------------------------------------------------------------

/** URL an editor resolves the profile `$schema` from (the committed schema on the default branch). */
export const PROFILE_SCHEMA_URL =
  "https://raw.githubusercontent.com/jardo5/jardopi/master/profile.schema.json";

// Fresh Typebox nodes per call (never a shared reference across many properties).
const docBool = () => Type.Optional(Type.Boolean());
const docNum = () => Type.Optional(Type.Number());
const docStr = () => Type.Optional(Type.String());
const docStrArr = () => Type.Optional(Type.Array(Type.String()));
const docNight = () =>
  Type.Optional(
    Type.Union([
      Type.Object({ start: Type.Optional(Type.Number()), end: Type.Optional(Type.Number()) }),
      Type.Literal(false),
    ]),
  );
/** A forward-looking block reserved for a future config-consolidation pass. */
const docFuture = (description: string) =>
  Type.Optional(Type.Object({}, { additionalProperties: true, description }));

/**
 * The documentation schema for a whole profile file. Serialized verbatim to
 * `profile.schema.json`; every field is optional and the object is permissive.
 */
export const PROFILE_DOC_SCHEMA = Type.Object(
  {
    extensions: Type.Optional(GATE_SCHEMA),
    skills: Type.Optional(GATE_SCHEMA),
    permissions: docStr(),
    mcp: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    prompt: docStr(),
    model: docStr(),
    theme: docStr(),
    subagentPreset: docStr(),
    effort: docStr(),
    cacheAttribution: docBool(),
    bashTimeout: Type.Optional(BASH_TIMEOUT_SCHEMA),
    compaction: Type.Optional(COMPACTION_SCHEMA),
    memory: Type.Optional(MEMORY_SCHEMA),
    rtk: Type.Optional(RTK_SCHEMA),
    statusline: Type.Optional(STATUSLINE_SCHEMA),
    inclean: Type.Optional(INCLEAN_SCHEMA),
    verify: Type.Optional(
      Type.Object({
        greenLie: docBool(),
        doneGate: docBool(),
        receipt: docBool(),
        testOnNonzero: docBool(),
        citations: docBool(),
        diagnosticsOnEdit: docBool(),
        night: docNight(),
        gateTimeoutMs: docNum(),
        rateLimitMs: docNum(),
      }),
    ),
    scratch: Type.Optional(Type.Object({ ttlDays: docNum() })),
    caveman: Type.Optional(Type.Object({ output: docBool() })),
    loopguard: Type.Optional(Type.Object({ budgetUsd: docNum() })),
    drift: Type.Optional(
      Type.Object({
        classifier: docBool(),
        detour: docBool(),
        detourThreshold: docNum(),
        night: docNight(),
        rateLimitMs: docNum(),
        classifierTimeoutMs: docNum(),
      }),
    ),
    scope: Type.Optional(
      Type.Object({
        readBeforeEdit: docBool(),
        scopeGuard: docBool(),
        blastRadius: docBool(),
        maxFiles: docNum(),
        maxLines: docNum(),
        night: docNight(),
        rateLimitMs: docNum(),
      }),
    ),
    playbook: Type.Optional(Type.Object({ enabled: docBool() })),
    notify: Type.Optional(
      Type.Object({
        enabled: docBool(),
        minSeconds: docNum(),
        ntfy: Type.Optional(
          Type.Object({
            enabled: docBool(),
            server: docStr(),
            topic: docStr(),
            token: docStr(),
            priority: docNum(),
          }),
        ),
      }),
    ),
    plan: Type.Optional(Type.Object({ minSteps: docNum() })),
    cacheaudit: Type.Optional(Type.Object({ auto: docBool() })),
    approval: Type.Optional(Type.Object({ posture: docStr(), autoApprove: docStrArr() })),
    sandbox: Type.Optional(
      Type.Object({ mode: docStr(), approval: docStr(), trustedFolders: docStrArr() }),
    ),
    queue: Type.Optional(
      Type.Object({ enabled: docBool(), defaultLane: docStr(), watchdogMs: docNum() }),
    ),
    osc: Type.Optional(
      Type.Object({ hyperlinks: docBool(), marks: docBool(), progress: docBool() }),
    ),
    codegraph: Type.Optional(Type.Object({ autoIndex: docBool() })),
    web: Type.Optional(
      Type.Object({
        fetchBackend: docStr(),
        searchBackend: docStr(),
        searxngUrl: docStr(),
        cookieReuse: docBool(),
      }),
    ),
    atlassian: Type.Optional(Type.Object({ readOnly: docBool(), legacy3lo: docBool() })),
    codeIntel: docFuture("code-intel tunables (jardopi-code-intel)"),
    debug: docFuture("debug tunables (jardopi-debug)"),
    anthropic: docFuture("Anthropic provider tunables (jardopi-anthropic-billing)"),
    providers: docFuture("provider defaults (config consolidation)"),
    openrouter: docFuture("OpenRouter tunables (jardopi-openrouter)"),
    mysql: docFuture("MySQL tunables (jardopi-mysql)"),
    subagents: docFuture("subagent tunables (jardopi-subagents)"),
  },
  {
    $schema: "http://json-schema.org/draft-07/schema#",
    $id: PROFILE_SCHEMA_URL,
    title: "jardopi profile",
    description:
      "A jardopi profile (jardopi/profiles/<name>.json). Permissive: unknown keys are allowed; this schema drives editor autocomplete and value-type hints, not enforcement.",
    additionalProperties: true,
  },
);

export interface JardopiState {
  activeProfile?: string;
  /** Misc cross-session switches (cached versions, flags). */
  cache?: Record<string, unknown>;
}

export const DEFAULT_PROFILE = "personal";

/**
 * Last-known-good state, kept in memory and keyed by the resolved state.json
 * path. A transient read — a file caught mid-write by another session/subagent,
 * or a momentarily unparseable one — returns this instead of an empty `{}`, so a
 * blank state never masquerades as "no active profile" and drives a silent reset
 * to default. The path key drops the cache when the state home changes
 * (a different PI_CODING_AGENT_DIR, e.g. between tests).
 */
let lastGoodState: JardopiState | undefined;
let cachedStatePath: string | undefined;

/** mtime-keyed cache of the last valid state.json parse (single slot; path-guarded). */
let stateCache: MtimeEntry<JardopiState> | undefined;

/** mtime-keyed cache of validated profiles, keyed by profile file path. */
const profileCache = new Map<string, MtimeEntry<Profile | undefined>>();

/** mtime-keyed cache of project `.pi/jardopi/profile` pins, keyed by pin file path. */
const pinCache = new Map<string, MtimeEntry<string>>();

function syncStateCache(path: string): void {
  if (path !== cachedStatePath) {
    cachedStatePath = path;
    lastGoodState = undefined;
    stateCache = undefined;
  }
}

/**
 * Read `jardopi/state.json`. A genuine first run (absent file) yields the empty
 * state; a transient or corrupt read reuses the last-known-good so the active
 * profile is never silently lost when another process is mid-write.
 */
export function readState(): JardopiState {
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
      lastGoodState = parsed as JardopiState;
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
 * Shallow-merge a patch into `jardopi/state.json`, written atomically (temp file
 * + rename) so a concurrent reader — another session or a subagent starting up —
 * never observes a truncated file and mistakes it for "no active profile"
 *. The in-memory last-known-good is updated in lock-step.
 */
export function writeState(patch: Partial<JardopiState>): JardopiState {
  stateDir("."); // ensure jardopi home exists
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

/**
 * Resolve the active profile name: project `.pi/jardopi/profile` override →
 * state.json last-used → "personal".
 */
export function activeProfile(cwd?: string): string {
  if (cwd !== undefined) {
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
      if (name !== "") return name;
    }
  }
  return readState().activeProfile ?? DEFAULT_PROFILE;
}

/** Path of a profile file. */
export function profilePath(name: string): string {
  return join(stateDir("profiles"), `${name}.json`);
}

/** Names of all profile files on disk. */
export function listProfiles(): string[] {
  const dir = stateDir("profiles");
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -5))
      .toSorted();
  } catch {
    return [];
  }
}

/** Parse + validate one profile's raw JSON; undefined when it fails schema validation. */
function parseProfile(name: string, raw: string): Profile | undefined {
  const parsed: unknown = JSON.parse(raw);
  if (Check(PROFILE_BODY_SCHEMA, parsed)) {
    // `$schema` is an editor annotation, not profile data — drop it on read so
    // it never leaks into the Profile object (writeProfile re-seeds it).
    const body: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
    delete body["$schema"];
    return { name, ...(body as Omit<Profile, "name">) };
  }
  return undefined;
}

/** Read one profile; undefined when the file is missing or fails schema validation. */
export function readProfile(name: string): Profile | undefined {
  // mtime-cached: a valid parse is reused until the file changes on disk; a
  // schema-invalid file caches `undefined`; a missing/corrupt-JSON file returns
  // undefined without caching (statSync throws / parse throws → fallback).
  return readFileMtimeCached(
    profileCache,
    profilePath(name),
    (raw) => parseProfile(name, raw),
    () => undefined,
  );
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

/** Is an extension enabled under the active profile? Default: yes. */
export function isEnabled(extension: string, cwd?: string): boolean {
  return gateAllows(readProfile(activeProfile(cwd))?.extensions, extension);
}

/** Permission ruleset name for a profile (the loose `personal` ruleset when unset). */
export function rulesetFor(profile: Profile | undefined): string {
  return profile?.permissions ?? "personal";
}

/** Whether input filler-compress is on for a profile (jardopi-inclean; default ON — off only when explicitly false). */
export function incleanFillerEnabled(profile: Profile | undefined): boolean {
  return profile?.inclean?.filler !== false;
}

/** Whether cache-break attribution is on for a profile (jardopi-anthropic-billing; default OFF). */
export function cacheAttributionEnabled(profile: Profile | undefined): boolean {
  return profile?.cacheAttribution === true;
}

/** Whether memory auto-capture is on for a profile (jardopi-memory; default OFF). */
export function memoryAutoCaptureEnabled(profile: Profile | undefined): boolean {
  return profile?.memory?.autoCapture === true;
}

/** Whether memory dream consolidation is on for a profile (jardopi-memory; default OFF). */
export function memoryDreamEnabled(profile: Profile | undefined): boolean {
  return profile?.memory?.dream === true;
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
}

/** The live state.json watcher, if armed (tests). */
export function currentProfileWatcher(): FSWatcher | undefined {
  return watcher;
}

/**
 * Subscribe to profile switches. In-process switches fire synchronously;
 * external writes to state.json are picked up via fs.watch. Returns an
 * unsubscribe function.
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
