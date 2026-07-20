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
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { projectOverrideDir, statePath, stateDir } from "./paths.ts";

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
  /** Skill gating (jardopi-skills), same semantics as `extensions` (T-085). */
  skills?: ToggleGate;
  /** Subagent preset name (jardopi-subagents; overrides the stored preset when set, T-085). */
  subagentPreset?: string;
  /** Default thinking level (jardopi-effort; a live /effort choice wins over it, T-085). */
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
    /** Segments recovery mode: write per-segment markdown + summary pointers, off by default (T-201). */
    segments?: boolean;
  };
  /**
   * Memory tunables (jardopi-memory). `reSearch` = post-compaction re-search,
   * off by default (T-201). `autoCapture` = boundary fact extractor that grows
   * the store from the transcript via a cheap LLM, off by default (T-199).
   * `dream` = gated consolidation pass that dedupes/reorganizes the grown store,
   * off by default (T-200).
   */
  memory?: { reSearch?: boolean; autoCapture?: boolean; dream?: boolean };
  /** rtk proxy tunables (jardopi-rtk; unset fields fall back to its code defaults). */
  rtk?: { bypassPrefix?: string; binary?: string };
  /** Statusline display toggles (jardopi-statusline). `tempo` = the TTFT/TPS tempo ledger, off by default (T-192). */
  statusline?: { tempo?: boolean };
  /** Input-cleaning tunables (jardopi-inclean; ANSI-strip is always on, this gates filler-compress, default on). */
  inclean?: { filler?: boolean };
  /** Prompt-cache break attribution (jardopi-anthropic-billing; off unless explicitly true, T-188). */
  cacheAttribution?: boolean;
  /**
   * Extension config blocks declared here as the typed source of truth (T-267).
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
  /** Two-lane steer default (jardopi-queue; steer|followUp, default steer). */
  queue?: { defaultLane?: string };
  /** Terminal OSC escapes (jardopi-osc; all off by default). */
  osc?: { hyperlinks?: boolean; marks?: boolean; progress?: boolean };
  /** Web access backends (jardopi-web; by name, never credentials). */
  web?: {
    fetchBackend?: string;
    searchBackend?: string;
    searxngUrl?: string;
    cookieReuse?: boolean;
  };
  /** Atlassian access (jardopi-atlassian; read-only by default). */
  atlassian?: { readOnly?: boolean; legacy3lo?: boolean };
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

const STATUSLINE_SCHEMA = Type.Object({
  tempo: Type.Optional(Type.Boolean()),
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
 * loopguard) are typed on the `Profile` interface above (the source-of-truth
 * shape) but intentionally NOT re-listed in this runtime gate: each of those
 * extensions reads its block DEFENSIVELY and coerces a mistyped value, so
 * validating them strictly here would let one bad subfield invalidate the whole
 * profile — the opposite of fault isolation. Editor-side validation belongs in a
 * generated `$schema`, not this runtime `Check` (T-267).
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
  statusline: Type.Optional(STATUSLINE_SCHEMA),
  inclean: Type.Optional(INCLEAN_SCHEMA),
  cacheAttribution: Type.Optional(Type.Boolean()),
});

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
 * to default (T-161). The path key drops the cache when the state home changes
 * (a different PI_CODING_AGENT_DIR, e.g. between tests).
 */
let lastGoodState: JardopiState | undefined;
let cachedStatePath: string | undefined;

function syncStateCache(path: string): void {
  if (path !== cachedStatePath) {
    cachedStatePath = path;
    lastGoodState = undefined;
  }
}

/**
 * Read `jardopi/state.json`. A genuine first run (absent file) yields the empty
 * state; a transient or corrupt read reuses the last-known-good so the active
 * profile is never silently lost when another process is mid-write (T-161).
 */
export function readState(): JardopiState {
  const path = statePath();
  syncStateCache(path);
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    // Absent (first run) or a transient read error — the last good, else empty.
    return lastGoodState ?? {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      lastGoodState = parsed as JardopiState;
      return lastGoodState;
    }
  } catch {
    // Present but unparseable — a partial write caught mid-truncate by another
    // process. Keep the last good rather than resetting to default (T-161).
  }
  return lastGoodState ?? {};
}

/**
 * Shallow-merge a patch into `jardopi/state.json`, written atomically (temp file
 * + rename) so a concurrent reader — another session or a subagent starting up —
 * never observes a truncated file and mistakes it for "no active profile"
 * (T-161). The in-memory last-known-good is updated in lock-step.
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
      if (existsSync(pin)) {
        const name = readFileSync(pin, "utf8").trim();
        if (name !== "") return name;
      }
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

/** Read one profile; undefined when the file is missing or fails schema validation. */
export function readProfile(name: string): Profile | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(profilePath(name), "utf8"));
    if (Check(PROFILE_BODY_SCHEMA, parsed)) {
      return { name, ...(parsed as Omit<Profile, "name">) };
    }
  } catch {
    // missing or invalid profile
  }
  return undefined;
}

/** Write a profile file. */
export function writeProfile(profile: Profile): void {
  const { name, ...body } = profile;
  writeFileSync(profilePath(name), `${JSON.stringify(body, null, 2)}\n`);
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

/** Whether cache-break attribution is on for a profile (jardopi-anthropic-billing; default OFF, T-188). */
export function cacheAttributionEnabled(profile: Profile | undefined): boolean {
  return profile?.cacheAttribution === true;
}

/** Whether memory auto-capture is on for a profile (jardopi-memory; default OFF, T-199). */
export function memoryAutoCaptureEnabled(profile: Profile | undefined): boolean {
  return profile?.memory?.autoCapture === true;
}

/** Whether memory dream consolidation is on for a profile (jardopi-memory; default OFF, T-200). */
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
