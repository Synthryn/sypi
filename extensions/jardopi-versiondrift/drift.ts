/**
 * jardopi-versiondrift/drift — decide when the host has drifted, and say so once.
 *
 * The last-seen {@link HostProbe} is cached per-machine under `~/.pi` (L3, via
 * core `readJsonState`/`writeJsonState` — never the repo). On each session start
 * we probe the live host and compare: a changed Pi version, a capability that
 * vanished (silent-`undefined` risk), or one that newly appeared each surface a
 * single-line banner. An unchanged host stays silent — the cached probe is
 * reused, so the standing cost is one banner line only when something moved.
 */
import { join } from "node:path";
import { Type, type Static } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readJsonState, stateDir, writeJsonState } from "../../core/index.ts";
import { type HostProbe, probeHost, readPiVersion } from "./probe.ts";

/** The cached last-seen probe for this box. `present`/`missing` are stored as
 * plain strings so a probe taken under a different capability list still reads. */
const DRIFT_STATE_SCHEMA = Type.Object({
  piVersion: Type.String(),
  present: Type.Array(Type.String()),
  missing: Type.Array(Type.String()),
  fingerprint: Type.String(),
  seenAt: Type.Number(),
});
export type DriftState = Static<typeof DRIFT_STATE_SCHEMA>;

/** Per-machine cache path: `~/.pi/agent/jardopi/versiondrift/state.json`. */
export function driftStatePath(): string {
  return join(stateDir("versiondrift"), "state.json");
}

/** The outcome of comparing the live probe against the cached one. */
export interface DriftDecision {
  /** Whether the host drifted enough to surface a banner. */
  readonly changed: boolean;
  /** Notify severity: `warning` when a capability is absent, else `info`. */
  readonly level: "info" | "warning";
  /** Human phrases describing what moved (empty when nothing did). */
  readonly reasons: string[];
  /** The one-line banner, present iff `changed`. */
  readonly banner: string | undefined;
}

const BANNER_PREFIX = "Pi host drift";

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

function absentReason(missing: readonly string[]): string {
  return (
    `${missing.length} expected ${plural(missing.length, "capability", "capabilities")} ` +
    `absent (${missing.join(", ")})`
  );
}

function compose(reasons: readonly string[]): string {
  return `${BANNER_PREFIX} — ${reasons.join("; ")}`;
}

/**
 * Compare the cached probe against a fresh one (pure). First run adopts the host
 * as a silent baseline unless a capability is already absent (surface it the
 * first time we notice). Otherwise an unchanged fingerprint stays quiet, and any
 * version/capability move fires exactly one banner — then re-baselines to quiet.
 */
export function decideDrift(previous: DriftState | undefined, probe: HostProbe): DriftDecision {
  const reasons: string[] = [];

  if (previous === undefined) {
    if (probe.missing.length === 0) {
      return { changed: false, level: "info", reasons, banner: undefined };
    }
    reasons.push(absentReason(probe.missing));
    return { changed: true, level: "warning", reasons, banner: compose(reasons) };
  }

  // Same version and same present set — nothing drifted; reuse the cached probe.
  if (previous.fingerprint === probe.fingerprint) {
    return { changed: false, level: "info", reasons, banner: undefined };
  }

  let level: "info" | "warning" = "info";
  // Suppress a noisy `unknown`<->real version flip: when `pi` is not always on
  // PATH, `pi --version` alternates between a real version and "unknown" across
  // sessions. That flip is PATH noise, not host drift, so only report a version
  // change between two *known* versions. The capability set below still drives
  // real drift detection, so a genuine capability change fires regardless.
  const versionChanged = previous.piVersion !== probe.piVersion;
  const unknownFlip =
    versionChanged && (previous.piVersion === "unknown" || probe.piVersion === "unknown");
  if (versionChanged && !unknownFlip) {
    reasons.push(`version ${previous.piVersion} → ${probe.piVersion}`);
  }
  if (probe.missing.length > 0) {
    reasons.push(absentReason(probe.missing));
    level = "warning";
  }
  const gained = probe.present.filter((cap) => !previous.present.includes(cap));
  if (gained.length > 0) {
    reasons.push(`newly available: ${gained.join(", ")}`);
  }
  if (reasons.length === 0) {
    // Fingerprint differs but nothing was reported. If the sole difference is a
    // suppressed `unknown`<->real version flip (capabilities identical), nothing
    // real drifted — stay silent. Otherwise the present set was reordered under
    // an unchanged version; guard so a fired banner is never empty.
    if (unknownFlip) {
      return { changed: false, level: "info", reasons, banner: undefined };
    }
    reasons.push("host capability set changed");
  }
  return { changed: true, level, reasons, banner: compose(reasons) };
}

/** Serialize a probe into its cached form, stamped with the current time. */
function toState(probe: HostProbe): DriftState {
  return {
    piVersion: probe.piVersion,
    present: [...probe.present],
    missing: [...probe.missing],
    fingerprint: probe.fingerprint,
    seenAt: Date.now(),
  };
}

/**
 * One session-start drift check: probe the host, compare against the cached
 * probe, surface a banner on drift, and re-baseline the cache to the current
 * host so the next session compares against it. Returns the decision (for tests
 * and the identity self-test). Never throws for the caller — a version-read failure degrades to
 * `"unknown"` inside {@link readPiVersion}.
 */
export async function runDrift(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  readVersion: () => Promise<string> = () => readPiVersion(pi),
): Promise<DriftDecision> {
  const probe = await probeHost(pi, readVersion);
  const path = driftStatePath();
  const previous = readJsonState(path, DRIFT_STATE_SCHEMA, undefined);
  const decision = decideDrift(previous, probe);

  // Re-baseline regardless, so a surfaced drift is announced once, not every run.
  writeJsonState(path, toState(probe));

  if (decision.changed && decision.banner !== undefined) {
    ctx.ui.notify(decision.banner, decision.level);
  }
  return decision;
}
