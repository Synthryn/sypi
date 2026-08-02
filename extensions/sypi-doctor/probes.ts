/**
 * sypi-doctor/probes — deterministic, read-only health probes behind
 * `/doctor`, aggregated by the pure `buildReport`. Impure filesystem reads
 * live in `collect.ts`, injected as seams, so every probe here is pure.
 */
import type { AuthMap, CheapProvider, CheapQueryFailure } from "../../core/llm-child.ts";
import type { GateDescriptor } from "@synthryn/sypi-coding-agent/extension-api";
import { type Profile, PROFILE_DOC_SCHEMA } from "../../core/profile.ts";
import { credentialValid, resolveCheapProvider } from "../../core/llm-child.ts";
import {
  SANDBOX_SCOPE_NOTE,
  type SandboxResolution,
  type SandboxSupport,
} from "../../core/sandbox/index.ts";
import { probeConfig as buildConfigProbe, type ConfigResources } from "./render.ts";

export type { ConfigResources };

export type Health = "ok" | "warn" | "fail";

const KNOWN_PROFILE_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(PROFILE_DOC_SCHEMA.properties),
  "$schema",
  "name",
]);

export interface ProbeResult {
  readonly id: string;
  readonly title: string;
  readonly health: Health;
  readonly summary: string;
  readonly detail: readonly string[];
}

export interface DoctorReport {
  /** Epoch ms the report was built at (the seams' single clock read). */
  readonly generatedAt: number;
  /** Worst health across all probes. */
  readonly overall: Health;
  readonly probes: readonly ProbeResult[];
}

export type StateHealth = "ok" | "absent" | "corrupt";

export interface ScratchUsage {
  readonly bytes: number;
  /** Number of direct per-session subdirectories under the scratch root. */
  readonly sessions: number;
  /** True when the bounded walk hit its node cap (size is a floor, not exact). */
  readonly truncated: boolean;
}

/** Read-only runtime facts shown even when every check is healthy. */
export interface RuntimeFacts {
  readonly identity: string;
  readonly version: string;
  readonly cwd: string;
  readonly activeProfile: string;
  readonly statePath: string;
}

/** Roster status produced from the same read-only lint used at session start. */
export interface RosterSnapshot {
  readonly agents: number;
  readonly issues: readonly string[];
  /** Undefined means the host did not expose its live tool list. */
  readonly toolNames: readonly string[] | undefined;
}

export function rollup(healths: readonly Health[]): Health {
  if (healths.includes("fail")) return "fail";
  if (healths.includes("warn")) return "warn";
  return "ok";
}

/** Human duration from ms: `45m`, `2h04`, `3d5h`. Clamped at 0. */
export function formatDuration(ms: number): string {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  if (totalMin < 60) return `${totalMin}m`;
  const totalHours = Math.floor(totalMin / 60);
  const minutes = totalMin % 60;
  if (totalHours < 24) {
    return minutes > 0 ? `${totalHours}h${String(minutes).padStart(2, "0")}` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d${hours}h` : `${days}d`;
}

/** Human byte size: `842 B`, `3.4 MB`, `12 GB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit] ?? "TB"}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// auth — per-provider validity + OAuth expiry
// ---------------------------------------------------------------------------

export interface AuthRow {
  readonly provider: string;
  readonly valid: boolean;
  readonly note: string;
}

function authNote(value: unknown, now: number): { valid: boolean; note: string } {
  const valid = credentialValid(value, now);
  if (!isRecord(value)) return { valid, note: "malformed entry" };
  const type = value["type"];
  if (type === "api_key") {
    return { valid, note: valid ? "api key" : "api key missing" };
  }
  if (type === "oauth") {
    if (typeof value["access"] !== "string" || value["access"] === "") {
      return { valid: false, note: "oauth, no access token" };
    }
    const expires = value["expires"];
    const hasRefresh = typeof value["refresh"] === "string" && value["refresh"] !== "";
    if (typeof expires === "number") {
      if (expires > now)
        return { valid, note: `oauth, expires in ${formatDuration(expires - now)}` };
      return hasRefresh
        ? { valid, note: "oauth, access expired — refreshes on use" }
        : { valid: false, note: "oauth, expired and no refresh token" };
    }
    return { valid, note: hasRefresh ? "oauth, refreshable" : "oauth" };
  }
  return {
    valid,
    note: typeof type === "string" ? `unknown type "${type}"` : "unknown credential",
  };
}

export function authRows(auth: AuthMap, now: number): AuthRow[] {
  return Object.keys(auth)
    .toSorted()
    .map((provider) => {
      const { valid, note } = authNote(auth[provider], now);
      return { provider, valid, note };
    });
}

export function probeAuth(auth: AuthMap, now: number): ProbeResult {
  const rows = authRows(auth, now);
  if (rows.length === 0) {
    return {
      id: "auth",
      title: "provider auth",
      health: "warn",
      summary: "no credentials in auth.json (run the provider OAuth logins on this box)",
      detail: [],
    };
  }
  const validCount = rows.filter((r) => r.valid).length;
  const health: Health = validCount === 0 ? "fail" : validCount < rows.length ? "warn" : "ok";
  return {
    id: "auth",
    title: "provider auth",
    health,
    summary: `${validCount}/${rows.length} providers valid`,
    detail: rows.map((r) =>
      r.valid
        ? `${r.provider} — ${r.note}`
        : `${r.provider} — ${r.note} [INVALID] — sign in again or replace its credential`,
    ),
  };
}

// ---------------------------------------------------------------------------
// cheapQuery reachability + recent failure ring
// ---------------------------------------------------------------------------

export function probeCheapQuery(
  auth: AuthMap,
  now: number,
  catalog: readonly CheapProvider[],
): ProbeResult {
  const provider = resolveCheapProvider(auth, now, catalog);
  if (provider !== undefined) {
    return {
      id: "cheap-query",
      title: "background LLM (capture/dream)",
      health: "ok",
      summary: `reachable via ${provider.authKey}`,
      detail: [`model ${provider.model}`],
    };
  }
  return {
    id: "cheap-query",
    title: "background LLM (capture/dream)",
    health: "warn",
    summary: "no cheap provider authed — offline capture/dream passes will no-op",
    detail: [
      `tried: ${catalog.map((c) => c.authKey).join(", ")}`,
      "next: sign in to one listed provider or leave background passes disabled",
    ],
  };
}

const FAILURE_DETAIL_CAP = 5;

export function probeCheapFailures(
  failures: readonly CheapQueryFailure[],
  now: number,
): ProbeResult {
  if (failures.length === 0) {
    return {
      id: "cheap-failures",
      title: "background LLM failures",
      health: "ok",
      summary: "none recorded this session",
      detail: [],
    };
  }
  const newestFirst = failures.toReversed();
  const detail = newestFirst
    .slice(0, FAILURE_DETAIL_CAP)
    .map((f) => `${f.provider}: ${f.reason} (${formatDuration(now - f.timestamp)} ago)`);
  return {
    id: "cheap-failures",
    title: "background LLM failures",
    health: "warn",
    summary: `${failures.length} recent failure(s) — a background pass silently produced nothing`,
    detail,
  };
}

// ---------------------------------------------------------------------------
// rtk proxy binary
// ---------------------------------------------------------------------------

export function probeRtk(binary: string, binaryExists: (binary: string) => boolean): ProbeResult {
  const present = binaryExists(binary);
  return {
    id: "rtk",
    title: "rtk proxy binary",
    health: present ? "ok" : "warn",
    summary: present ? `${binary} on PATH` : `${binary} not found — bash runs raw (unproxied)`,
    detail: present
      ? []
      : ["rtk is per-machine (not chezmoi-synced); install it or set profile.rtk.binary"],
  };
}

// ---------------------------------------------------------------------------
// always-visible runtime facts, extensions, roster, and live tools
// ---------------------------------------------------------------------------

export function probeRuntime(runtime: RuntimeFacts): ProbeResult {
  return {
    id: "runtime",
    title: "runtime",
    health: "ok",
    summary: `${runtime.identity} ${runtime.version} · cwd ${runtime.cwd} · profile ${runtime.activeProfile} · state ${runtime.statePath}`,
    detail: [],
  };
}

export function probeExtensions(names: readonly string[] | undefined): ProbeResult {
  if (names === undefined) {
    return {
      id: "extensions",
      title: "extension packages",
      health: "warn",
      summary: "installed extension packages could not be read",
      detail: ["next: verify the installed extensions directory is readable"],
    };
  }
  return {
    id: "extensions",
    title: "extension packages",
    health: "ok",
    summary: `sypi-doctor loaded · ${names.length} extension package${names.length === 1 ? "" : "s"} installed`,
    detail: [],
  };
}

export function probeRoster(snapshot: RosterSnapshot): ProbeResult {
  const toolSummary =
    snapshot.toolNames === undefined
      ? "live tool list unavailable"
      : `${snapshot.toolNames.length} live tool${snapshot.toolNames.length === 1 ? "" : "s"}`;
  if (snapshot.toolNames === undefined) {
    return {
      id: "roster",
      title: "agent roster",
      health: "warn",
      summary: `${snapshot.agents} agent definitions · ${toolSummary}`,
      detail: ["next: update the host so /doctor can inspect live tool availability"],
    };
  }
  if (snapshot.issues.length === 0) {
    return {
      id: "roster",
      title: "agent roster",
      health: "ok",
      summary: `${snapshot.agents} agent definition${snapshot.agents === 1 ? "" : "s"} · ${toolSummary}`,
      detail: [],
    };
  }
  return {
    id: "roster",
    title: "agent roster",
    health: "warn",
    summary: `${snapshot.issues.length} roster problem${snapshot.issues.length === 1 ? "" : "s"} across ${snapshot.agents} agent definitions`,
    detail: [
      ...snapshot.issues,
      "next: correct the named roster tool or profile, then run /doctor again",
    ],
  };
}

// ---------------------------------------------------------------------------
// MCP server reachability
// ---------------------------------------------------------------------------

export type McpState = "reachable" | "missing" | "remote" | "disabled" | "gated" | "malformed";

/** One MCP server row, mirroring sypi-mcp's classify order (never imports it). */
export interface McpRow {
  readonly name: string;
  readonly state: McpState;
  readonly note: string;
}

function classifyMcp(
  name: string,
  raw: unknown,
  activeProfileName: string,
  binaryExists: (binary: string) => boolean,
): McpRow {
  if (!isRecord(raw)) return { name, state: "malformed", note: "config is not an object" };
  if (raw["enabled"] === false) return { name, state: "disabled", note: "enabled:false" };
  const profiles = raw["profiles"];
  if (Array.isArray(profiles)) {
    const gate = profiles.filter((p): p is string => typeof p === "string");
    if (gate.length > 0 && !gate.includes(activeProfileName)) {
      return { name, state: "gated", note: `gated to ${gate.join(", ")}` };
    }
  }
  const command = raw["command"];
  if (typeof command === "string" && command !== "") {
    return binaryExists(command)
      ? { name, state: "reachable", note: `${command} on PATH` }
      : { name, state: "missing", note: `${command} not found on PATH` };
  }
  const url = raw["url"];
  if (typeof url === "string" && url !== "") {
    return { name, state: "remote", note: `${url} (not probed)` };
  }
  return { name, state: "malformed", note: 'missing "command" and "url"' };
}

export function mcpRows(
  profile: Profile | undefined,
  activeProfileName: string,
  binaryExists: (binary: string) => boolean,
): McpRow[] {
  const mcp = profile?.mcp;
  if (mcp === undefined) return [];
  return Object.entries(mcp)
    .map(([name, raw]) => classifyMcp(name, raw, activeProfileName, binaryExists))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

export function probeMcp(
  profile: Profile | undefined,
  activeProfileName: string,
  binaryExists: (binary: string) => boolean,
): ProbeResult {
  const rows = mcpRows(profile, activeProfileName, binaryExists);
  if (rows.length === 0) {
    return {
      id: "mcp",
      title: "MCP servers",
      health: "ok",
      summary: "none configured in the active profile",
      detail: [],
    };
  }
  const probed = rows.filter((r) => r.state === "reachable" || r.state === "missing");
  const reachable = rows.filter((r) => r.state === "reachable").length;
  const anyMissing = rows.some((r) => r.state === "missing");
  const anyMalformed = rows.some((r) => r.state === "malformed");
  const health: Health = anyMissing || anyMalformed ? "warn" : "ok";
  const summary =
    probed.length > 0
      ? `${reachable}/${probed.length} reachable`
      : `${rows.length} configured (none locally probable)`;
  return {
    id: "mcp",
    title: "MCP servers",
    health,
    summary,
    detail: rows.map((r) => {
      if (r.state === "missing")
        return `${r.name} — ${r.note} — next: install it or disable this MCP server`;
      if (r.state === "malformed")
        return `${r.name} — ${r.note} — next: add command or url, or remove it`;
      return `${r.name} — ${r.note}`;
    }),
  };
}

// ---------------------------------------------------------------------------
// codegraph index freshness
// ---------------------------------------------------------------------------

/** The persisted codegraph index, read structurally (never via the extension). */
export interface CodegraphSnapshot {
  /** False when no snapshot file exists yet (never indexed on this box/repo). */
  readonly present: boolean;
  /** Epoch ms the snapshot was built at; 0 when absent. */
  readonly builtAt: number;
  readonly files: number;
  readonly defs: number;
  readonly refs: number;
}

/** Warn once a present snapshot is older than this (age since its last build). */
export const CODEGRAPH_STALE_MS = 24 * 60 * 60 * 1000; // 24h

export function probeCodegraph(snapshot: CodegraphSnapshot, now: number): ProbeResult {
  if (!snapshot.present) {
    return {
      id: "codegraph",
      title: "codegraph index",
      health: "warn",
      summary: "no index built yet",
      detail: ["next: run codegraph once, or enable profile codegraph.autoIndex"],
    };
  }
  const age = now - snapshot.builtAt;
  const stale = age > CODEGRAPH_STALE_MS;
  return {
    id: "codegraph",
    title: "codegraph index",
    health: stale ? "warn" : "ok",
    summary: `${snapshot.defs} symbol(s) across ${snapshot.files} file(s), built ${formatDuration(age)} ago`,
    detail: stale
      ? [
          "next: refresh with codegraph op:status refresh:true, or enable profile codegraph.autoIndex",
        ]
      : [],
  };
}

// ---------------------------------------------------------------------------
// profile / state parse health (silent self-heal fragility)
// ---------------------------------------------------------------------------

export function probeProfiles(
  profileNames: readonly string[],
  readProfileByName: (name: string) => Profile | undefined,
  stateHealth: StateHealth,
): ProbeResult {
  const bad = profileNames.filter((name) => readProfileByName(name) === undefined);
  const stateCorrupt = stateHealth === "corrupt";
  const health: Health = stateCorrupt || bad.length > 0 ? "fail" : "ok";
  const stateLine =
    stateHealth === "ok"
      ? "state.json parses"
      : stateHealth === "absent"
        ? "state.json absent (first run)"
        : "state.json CORRUPT — a live setting may be masked by last-known-good";
  const detail = [
    stateLine,
    ...(stateCorrupt
      ? ["next: repair state.json, or remove it to return to the default profile"]
      : []),
    ...bad.map((name) => `profile "${name}" fails to parse/validate — next: repair or remove it`),
  ];
  const summary = stateCorrupt
    ? "state.json corrupt"
    : bad.length > 0
      ? `${bad.length} profile(s) corrupt of ${profileNames.length}`
      : `${profileNames.length} profile(s) parse cleanly`;
  return { id: "profiles", title: "profile / state parse", health, summary, detail };
}

// ---------------------------------------------------------------------------
// verification gate discovery
// ---------------------------------------------------------------------------

export function probeGate(gate: GateDescriptor): ProbeResult {
  return {
    id: "gate",
    title: "verification gate",
    health: gate.found ? "ok" : "warn",
    summary: gate.found
      ? gate.commands.map((c) => c.label).join(" && ")
      : "no gate discovered — done-verification degrades",
    detail: gate.found ? [gate.reason] : [gate.reason, "next: add a check script for this project"],
  };
}

// ---------------------------------------------------------------------------
// scratch growth
// ---------------------------------------------------------------------------

/** Warn once the scratch tree exceeds this (bytes). TTL-sweep normally keeps it small. */
export const SCRATCH_WARN_BYTES = 512 * 1024 * 1024;

export function probeScratch(scratch: ScratchUsage): ProbeResult {
  const over = scratch.bytes > SCRATCH_WARN_BYTES;
  const size = `${scratch.truncated ? ">=" : ""}${formatBytes(scratch.bytes)}`;
  return {
    id: "scratch",
    title: "scratch dir",
    health: over ? "warn" : "ok",
    summary: `${size} across ${scratch.sessions} session dir(s)`,
    detail: over ? ["next: let TTL sweep stale sessions, or clear obsolete scratch dirs"] : [],
  };
}

/** Validate the active profile with the documented top-level key set. */
export function probeConfig(
  raw: Record<string, unknown> | undefined,
  resources: ConfigResources,
): ProbeResult {
  return buildConfigProbe(raw, resources, KNOWN_PROFILE_KEYS);
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// filesystem sandbox — coverage along its real dimensions (platform, tool
// scope, operation scope, enforce-vs-report-only), never an on/off boolean.
// A platform with no boundary reports "unavailable", never "on".
// ---------------------------------------------------------------------------

/** The coverage dimensions, stated with every report where the mechanism exists. */
function sandboxCoverage(support: SandboxSupport): string[] {
  return [
    support.detail,
    "tool scope: the bash tool only — write/edit tools and extension tools are not wrapped",
    "operation scope: file writes only — reads are unrestricted (credential files stay readable) and network is open",
    SANDBOX_SCOPE_NOTE,
  ];
}

export function probeSandbox(support: SandboxSupport, config: SandboxResolution): ProbeResult {
  const title = "filesystem sandbox";
  if (!support.enforced) {
    const requested = config.kind !== "off";
    return {
      id: "sandbox",
      title,
      health: requested ? "warn" : "ok",
      summary: requested
        ? "profile asks for a sandbox this platform does not provide — nothing is enforced"
        : "unavailable on this platform — nothing is enforced",
      detail: requested
        ? [
            support.detail,
            SANDBOX_SCOPE_NOTE,
            "next: use a supported platform or set sandbox.mode to off",
          ]
        : [support.detail, SANDBOX_SCOPE_NOTE],
    };
  }
  if (config.kind === "off") {
    return {
      id: "sandbox",
      title,
      health: "ok",
      summary: "off — bash writes run with no kernel boundary (no `sandbox` block, or mode off)",
      detail: [
        ...sandboxCoverage(support),
        "next: repair profile sandbox.mode (off, shadow, or enforce)",
      ],
    };
  }
  if (config.kind === "invalid") {
    return {
      id: "sandbox",
      title,
      health: "warn",
      summary:
        "profile `sandbox` field malformed — fell back to shadow (report-only, nothing denied)",
      detail: sandboxCoverage(support),
    };
  }
  return {
    id: "sandbox",
    title,
    health: "ok",
    summary:
      config.config.mode === "enforce"
        ? "enforce — the kernel denies bash writes outside the workspace boundary"
        : "shadow (report-only) — out-of-boundary bash writes are reported, never denied",
    detail: sandboxCoverage(support),
  };
}

// ---------------------------------------------------------------------------
// aggregation
// ---------------------------------------------------------------------------

/** Everything `buildReport` needs, injected so the report is deterministic in tests. */
export interface DoctorSeams {
  /** Single clock read for the whole report. */
  now: () => number;
  auth: AuthMap;
  catalog: readonly CheapProvider[];
  cheapFailures: readonly CheapQueryFailure[];
  rtkBinary: string;
  binaryExists: (binary: string) => boolean;
  activeProfile: Profile | undefined;
  activeProfileName: string;
  /** Raw parsed JSON of the active profile file (undefined when missing/unparseable), for config validation. */
  activeProfileRaw: Record<string, unknown> | undefined;
  profileNames: readonly string[];
  readProfileByName: (name: string) => Profile | undefined;
  stateHealth: StateHealth;
  gate: GateDescriptor;
  scratch: ScratchUsage;
  /** On-disk resource sets a profile may reference (config validation). */
  configResources: ConfigResources;
  /** The persisted codegraph index snapshot, read structurally. */
  codegraph: CodegraphSnapshot;
  /** Per-platform sandbox coverage claim (core/sandbox is the single source). */
  sandboxSupport: SandboxSupport;
  /** The active profile's resolved `sandbox` field. */
  sandboxConfig: SandboxResolution;
  /** Identity, version, cwd, profile, and state location visible on healthy runs. */
  runtime: RuntimeFacts;
  /** Installed extension package names, or undefined when unreadable. */
  extensionNames: readonly string[] | undefined;
  /** Read-only roster diagnostics plus host live-tool inventory. */
  roster: RosterSnapshot;
}

/**
 * Aggregate every probe into one report. The clock is read exactly once (so
 * "expires in / ago" figures share one `now`); ordered most-actionable first.
 */
export function buildReport(seams: DoctorSeams): DoctorReport {
  const now = seams.now();
  const probes: ProbeResult[] = [
    probeRuntime(seams.runtime),
    probeExtensions(seams.extensionNames),
    probeAuth(seams.auth, now),
    probeCheapQuery(seams.auth, now, seams.catalog),
    probeCheapFailures(seams.cheapFailures, now),
    probeRtk(seams.rtkBinary, seams.binaryExists),
    probeMcp(seams.activeProfile, seams.activeProfileName, seams.binaryExists),
    probeRoster(seams.roster),
    probeProfiles(seams.profileNames, seams.readProfileByName, seams.stateHealth),
    probeConfig(seams.activeProfileRaw, seams.configResources),
    probeSandbox(seams.sandboxSupport, seams.sandboxConfig),
    probeGate(seams.gate),
    probeScratch(seams.scratch),
    probeCodegraph(seams.codegraph, now),
  ];
  return { generatedAt: now, overall: rollup(probes.map((p) => p.health)), probes };
}
