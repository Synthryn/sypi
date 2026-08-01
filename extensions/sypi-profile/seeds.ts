import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PROFILE,
  describeProfileDiagnostic,
  type Profile,
  profilePath,
  readProfile,
  readState,
  resolvedProfileDiagnostics,
  sypiHome,
  writeProfile,
  writeState,
} from "./deps.ts";

/**
 * First-run profiles, seeded on session start. Four opinions rather than one
 * default and a manual: two say where you are working, two say what class of
 * model you are working with. Each sets only the fields its opinion actually
 * changes — everything else falls to its default, so switching profiles moves
 * a handful of behaviours rather than an unreadable wall of them.
 */
const SEED_PROFILES: Record<string, Omit<Profile, "name">> = {
  // Your own machine, your own repos: convenience on, nothing held back.
  personal: {
    description: "your own machine - loose permissions, memory learns as you go",
    permissions: "personal",
    memory: { autoCapture: true, reSearch: true },
    statusline: { contextMeter: true, usageLimit: true },
    osc: { hyperlinks: true, marks: true },
  },
  // Someone else's codebase. Nothing about it is captured, nothing about it is
  // trusted by default, and every guard is tighter than the standing default.
  work: {
    description: "someone else's codebase - guarded, nothing captured, nothing auto-trusted",
    permissions: "work",
    memory: { autoCapture: false, dream: false, reSearch: false },
    approval: { posture: "suggest" },
    sandbox: { mode: "shadow", approval: "on-request" },
    scope: { maxFiles: 3, maxLines: 80 },
    verify: { diagnosticsOnEdit: true },
    drift: { detourThreshold: 8 },
    statusline: { contextMeter: true, egress: true },
  },
  // A top-tier model: it plans well and holds a long context, so give it room
  // and stop interrupting it. The guards that stay on are the ones that check
  // outcomes rather than the ones that second-guess intent.
  frontier: {
    description: "a top-tier model - long leash, wide changes, fewer interruptions",
    effort: "high",
    compaction: { autoCompact: true, segments: true, threshold: 0.85, maxToolResultChars: 24_000 },
    budget: { compactAtPressure: 0.94 },
    memory: { autoCapture: true, dream: true, reSearch: true },
    drift: { detour: false },
    scope: { maxFiles: 12, maxLines: 600 },
    verify: { doneGate: true, receipt: true },
    survey: { tokenCap: 2_000 },
    statusline: { contextMeter: true, tempo: true, usageLimit: true },
  },
  // A small or cheap model: a narrow context to protect, prose that rambles,
  // and claims that need checking. Every extra model call is off; every
  // deterministic check is on.
  economy: {
    description: "a small or cheap model - tight context, tight scope, every claim checked",
    effort: "low",
    compaction: {
      autoCompact: true,
      truncateToolResults: true,
      threshold: 0.7,
      maxToolResultChars: 4_000,
    },
    budget: { compactAtPressure: 0.75, announceCache: "never" },
    memory: { autoCapture: false, dream: false },
    drift: { classifier: false, detourThreshold: 8 },
    scope: { maxFiles: 2, maxLines: 60 },
    verify: { doneGate: true, testOnNonzero: true, diagnosticsOnEdit: true },
    plan: { minSteps: 5 },
    survey: { tokenCap: 300 },
    outclean: { prose: true },
  },
};

/** The profiles a fresh install gets, in the order they are declared above. */
export const SHIPPED_PROFILES: readonly string[] = Object.keys(SEED_PROFILES);

/**
 * Write the seed profiles + active-profile state on first run. Idempotent
 * and never destructive: an existing profile file or state.json is left
 * untouched, so a user's edits always win.
 */
export function seedProfiles(): void {
  for (const [name, body] of Object.entries(SEED_PROFILES)) {
    if (existsSync(profilePath(name))) continue;
    writeProfile({ name, ...body });
  }
  retireLegacyPresets();
  // Set the active profile only on a GENUINE first run: activeProfile unset AND
  // no state.json on disk. A present-but-unreadable state.json (torn write,
  // corruption) must never be "seeded" over — that would cause a silent
  // work→default profile switch. Core's readState keeps a last-known-good
  // cache for transient failures; here we just refuse to write the default
  // when a state file exists that we couldn't read.
  if (readState().activeProfile === undefined && !existsSync(join(sypiHome(), "state.json"))) {
    writeState({ activeProfile: DEFAULT_PROFILE });
  }
}

/** True when state.json exists on disk but yielded no active profile — the
 *  corrupt-state case seedProfiles refuses to clobber; the caller
 *  surfaces it once per session. */
export function stateUnreadable(): boolean {
  return readState().activeProfile === undefined && existsSync(join(sypiHome(), "state.json"));
}

// ── legacy preset retirement ─────────────────────────────────────────

/**
 * Retired preset bundles, kept only so `retireLegacyPresets` can recognize a
 * pristine (never-edited) copy of `lean`/`full`/`paranoid` on disk and
 * remove it. A user-edited copy is left in place and stays selectable via
 * `/profile <name>`.
 */
const RETIRED_PRESETS: Record<string, Omit<Profile, "name">> = {
  lean: {
    effort: "low",
    compaction: { autoCompact: true, truncateToolResults: true },
    inclean: { filler: true },
  },
  full: {
    effort: "high",
    memory: { autoCapture: true, dream: true, reSearch: true },
    compaction: { autoCompact: true, segments: true },
    statusline: { tempo: true },
  },
  paranoid: {
    effort: "medium",
    memory: { autoCapture: false, dream: false, reSearch: false },
    compaction: { autoCompact: false, truncateToolResults: false },
    statusline: { tempo: true },
  },
};

/**
 * Bundled body for a profile name: a retired preset's pristine body, else a
 * seed, else empty (a plain custom profile resets to pure defaults).
 */
export function bundledProfileBody(name: string): Omit<Profile, "name"> {
  return RETIRED_PRESETS[name] ?? SEED_PROFILES[name] ?? {};
}

/** Canonical JSON (recursively key-sorted) for order-insensitive equality. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).toSorted();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

/**
 * Retired-seed migration: delete a retired preset file only when its bytes
 * still exactly match the pristine bundle (never-clobber); a user-edited
 * copy is left untouched as a normal, selectable profile.
 */
export function retireLegacyPresets(): void {
  for (const [name, body] of Object.entries(RETIRED_PRESETS)) {
    const existing = readProfile(name);
    if (existing === undefined) continue; // absent or malformed — nothing to retire
    const pristine: Profile = { name, ...body };
    if (canonicalJson(existing) === canonicalJson(pristine)) {
      unlinkSync(profilePath(name));
    }
  }
}

/** Diagnostics shown at a time, so a badly broken file reports rather than floods. */
const STARTUP_DIAGNOSTIC_LIMIT = 5;

/**
 * Report what is wrong with the profile layers this session resolved, one
 * notice per fault. A rejected value is an `error` (that setting is not in
 * effect); an unrecognized key is a `warning` (it loaded, it just does nothing).
 */
export function reportProfileDiagnostics(
  notify: (message: string, level: "info" | "warning" | "error") => void,
  cwd: string,
): void {
  const diagnostics = resolvedProfileDiagnostics(cwd);
  for (const diagnostic of diagnostics.slice(0, STARTUP_DIAGNOSTIC_LIMIT)) {
    const level = diagnostic.issue === "unknown" ? "warning" : "error";
    notify(`profile: ${describeProfileDiagnostic(diagnostic)}`, level);
  }
  const hidden = diagnostics.length - STARTUP_DIAGNOSTIC_LIMIT;
  if (hidden > 0) {
    notify(`profile: ${hidden} more problems in this profile - open /profile`, "warning");
  }
}
