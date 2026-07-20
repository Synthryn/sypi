/**
 * jardopi-doctor/probes — the deterministic, READ-ONLY health probes behind
 * `/doctor` (T-238) and the pure `buildReport` that aggregates them.
 *
 * Every probe is a pure function over already-gathered inputs (the impure
 * filesystem reads live in `collect.ts`, injected as seams). No probe spawns a
 * subprocess, makes a network call, or issues an LLM query — the whole report
 * is a snapshot of state that already exists, so it is instant, bounded, and
 * costs zero standing tokens. Nothing here mutates: `/doctor` only ever reads.
 *
 * The probes surface the failure classes that otherwise fail silent: per-box
 * OAuth reality + expiry (T-234), whether a cheap background provider is even
 * reachable (T-198) and the recent failure ring when it wasn't (T-203), the
 * forced rtk proxy's missing-binary degradation (T-204), MCP server
 * reachability, profile/state parse health (the silent self-heal fragility,
 * T-202/T-161), the discovered verification gate (T-217), and scratch growth.
 */
import {
  credentialValid,
  type AuthMap,
  type CheapProvider,
  type CheapQueryFailure,
  type GateDescriptor,
  type Profile,
  resolveCheapProvider,
} from "../../core/index.ts";

/** Coarse health of a single probe (and, rolled up, the whole report). */
export type Health = "ok" | "warn" | "fail";

/** One probe's verdict: a stable id, a title, a health, a one-line summary, and
 *  optional indented detail lines. */
export interface ProbeResult {
  readonly id: string;
  readonly title: string;
  readonly health: Health;
  readonly summary: string;
  readonly detail: readonly string[];
}

/** The aggregated `/doctor` snapshot. */
export interface DoctorReport {
  /** Epoch ms the report was built at (the seams' single clock read). */
  readonly generatedAt: number;
  /** Worst health across all probes. */
  readonly overall: Health;
  readonly probes: readonly ProbeResult[];
}

/** Parse state of a single JSON state file on disk. */
export type StateHealth = "ok" | "absent" | "corrupt";

/** Measured size of the per-session scratch tree. */
export interface ScratchUsage {
  readonly bytes: number;
  /** Number of direct per-session subdirectories under the scratch root. */
  readonly sessions: number;
  /** True when the bounded walk hit its node cap (size is a floor, not exact). */
  readonly truncated: boolean;
}

/** Worst health wins: any fail → fail, else any warn → warn, else ok. */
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
// auth (T-234) — per-provider validity + OAuth expiry
// ---------------------------------------------------------------------------

/** One provider's credential state, as `/doctor` reports it. */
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

/** Per-provider rows from an auth map, sorted by provider name. */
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
    detail: rows.map((r) => `${r.provider} — ${r.note}${r.valid ? "" : "  [INVALID]"}`),
  };
}

// ---------------------------------------------------------------------------
// cheapQuery reachability (T-198) + recent failure ring (T-203)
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
    detail: [`tried: ${catalog.map((c) => c.authKey).join(", ")}`],
  };
}

/** How many recent failures to spell out in the detail (newest first). */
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
// rtk proxy binary (T-204)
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
// MCP server reachability
// ---------------------------------------------------------------------------

/** Reachability state of one configured MCP server. */
export type McpState = "reachable" | "missing" | "remote" | "disabled" | "gated" | "malformed";

/** One MCP server row, mirroring jardopi-mcp's classify order (never imports it — L1). */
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

/** Classify every server in a profile's `mcp` map, sorted by name. */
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
    detail: rows.map((r) => `${r.name} — ${r.note}`),
  };
}

// ---------------------------------------------------------------------------
// profile / state parse health (T-202 / T-161 silent self-heal fragility)
// ---------------------------------------------------------------------------

export function probeProfiles(
  profileNames: readonly string[],
  readProfileByName: (name: string) => Profile | undefined,
  stateHealth: StateHealth,
): ProbeResult {
  // A listed profile file that fails to read/validate is corrupt or off-schema.
  const bad = profileNames.filter((name) => readProfileByName(name) === undefined);
  const stateCorrupt = stateHealth === "corrupt";
  const health: Health = stateCorrupt || bad.length > 0 ? "fail" : "ok";
  const stateLine =
    stateHealth === "ok"
      ? "state.json parses"
      : stateHealth === "absent"
        ? "state.json absent (first run)"
        : "state.json CORRUPT — a live setting may be masked by last-known-good";
  const detail = [stateLine, ...bad.map((name) => `profile "${name}" fails to parse/validate`)];
  const summary = stateCorrupt
    ? "state.json corrupt"
    : bad.length > 0
      ? `${bad.length} profile(s) corrupt of ${profileNames.length}`
      : `${profileNames.length} profile(s) parse cleanly`;
  return { id: "profiles", title: "profile / state parse", health, summary, detail };
}

// ---------------------------------------------------------------------------
// verification gate discovery (T-217)
// ---------------------------------------------------------------------------

export function probeGate(gate: GateDescriptor): ProbeResult {
  return {
    id: "gate",
    title: "verification gate",
    health: gate.found ? "ok" : "warn",
    summary: gate.found
      ? gate.commands.map((c) => c.label).join(" && ")
      : "no gate discovered — done-verification degrades",
    detail: [gate.reason],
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
    detail: over ? ["large — stale session dirs are auto-swept by TTL, or clear manually"] : [],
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
  profileNames: readonly string[];
  readProfileByName: (name: string) => Profile | undefined;
  stateHealth: StateHealth;
  gate: GateDescriptor;
  scratch: ScratchUsage;
}

/**
 * Aggregate every probe into one report. Pure: the clock is read exactly once
 * (so all "expires in / ago" figures share a consistent `now`) and every input
 * arrives via `seams`. Ordered most-actionable first (auth reality, then the
 * background-LLM path, then local tooling).
 */
export function buildReport(seams: DoctorSeams): DoctorReport {
  const now = seams.now();
  const probes: ProbeResult[] = [
    probeAuth(seams.auth, now),
    probeCheapQuery(seams.auth, now, seams.catalog),
    probeCheapFailures(seams.cheapFailures, now),
    probeRtk(seams.rtkBinary, seams.binaryExists),
    probeMcp(seams.activeProfile, seams.activeProfileName, seams.binaryExists),
    probeProfiles(seams.profileNames, seams.readProfileByName, seams.stateHealth),
    probeGate(seams.gate),
    probeScratch(seams.scratch),
  ];
  return { generatedAt: now, overall: rollup(probes.map((p) => p.health)), probes };
}
