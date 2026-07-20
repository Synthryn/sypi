/**
 * jardopi-l6test/selftest — arm on a Pi version change, then observe the live
 * outgoing identity and fail loud if L6 shaping broke (T-236).
 *
 * The trigger reuses the T-235 signals: on `session_start` we read the running
 * Pi version (`pi --version`) AND probe the live `pi.*` capability surface,
 * comparing both against the identity this box last verified clean, cached under
 * `~/.pi` (L3). A changed version, a drifted capability fingerprint, or a first
 * run ARMS the self-test for the session. The fingerprint arms INDEPENDENTLY of
 * the version, so an upgrade that leaves `pi` off PATH — where `pi --version`
 * reads "unknown" and the old version-only trigger stayed dormant (T-236's
 * monitoring gap) — still fires the identity check, because a Pi upgrade moves
 * the capability surface. We deliberately re-probe here rather than read
 * jardopi-versiondrift's cache: L1 forbids importing it, and its cache
 * re-baselines every `session_start`, so an unlucky load order would race our
 * read — our own probe is order-independent. The fingerprint is capability-only
 * (no version), so a bare `unknown`<->real version flip never churns it.
 *
 * While armed, a passive `before_provider_headers` listener sees the ACTUAL
 * headers each provider extension assembled (Pi fires it after the headers are
 * built, before the HTTP call). We never mutate them — this is a detector, not
 * an enforcer. The pure verdict lives in `reference.ts`. A clean observation
 * records the verified version (silent; the state file is the audit trail) and
 * the next session goes quiet; a failed one fires a `warning` notify and an
 * audit entry, and does NOT advance the marker so the check keeps nagging until
 * a clean session passes. Deterministic, zero LLM, bounded — the standing cost
 * is one `pi --version` per session only until the current version verifies.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Type, type Static } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readJsonState, stateDir, writeJsonState } from "../../core/index.ts";
import { checkIdentity, type IdentityVerdict, type ObservedHeaders } from "./reference.ts";

/**
 * The identity this box last verified clean: the Pi version AND the capability
 * fingerprint at that moment. `verifiedFingerprint` is optional so a state file
 * written by an older l6test (version only) still reads — an absent fingerprint
 * simply doesn't drive fingerprint-arming until the next version change records
 * one.
 */
const L6_STATE_SCHEMA = Type.Object({
  verifiedVersion: Type.String(),
  verifiedFingerprint: Type.Optional(Type.String()),
  verifiedAt: Type.Number(),
});
export type L6State = Static<typeof L6_STATE_SCHEMA>;

/** Per-machine cache path: `~/.pi/agent/jardopi/l6test/state.json`. */
export function l6StatePath(): string {
  return join(stateDir("l6test"), "state.json");
}

/** The custom-entry type this extension appends on a failure (audit trail). */
export const L6_ENTRY_TYPE = "jardopi-l6test";

const VERSION_TIMEOUT_MS = 2_000;
/** First semver-shaped token in the `pi --version` output. */
const SEMVER = /\d+\.\d+\.\d+[\w.-]*/;

/**
 * The running Pi version via `pi --version` — the on-PATH binary that loaded
 * this extension. Best-effort: a non-zero exit, an unparseable line, or a
 * missing/failing `exec` all yield `"unknown"`, which never arms the self-test
 * (drift can't be attributed to a version we couldn't read).
 */
export async function readPiVersion(pi: ExtensionAPI): Promise<string> {
  try {
    const result = await pi.exec("pi", ["--version"], { timeout: VERSION_TIMEOUT_MS });
    if (result.code !== 0) return "unknown";
    const match = SEMVER.exec(result.stdout);
    return match?.[0] ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * The `pi.*` members whose presence shapes jardopi's behaviour, in a stable
 * order. Kept as an INDEPENDENT copy of jardopi-versiondrift's probe idea (L1
 * forbids importing that extension); every entry is a real `ExtensionAPI` member.
 * A member that appears or vanishes across a Pi upgrade moves the fingerprint
 * below, which arms the self-test even when `pi --version` reads "unknown".
 */
const PROBED_CAPABILITIES = [
  "on",
  "registerTool",
  "registerCommand",
  "registerShortcut",
  "registerFlag",
  "registerProvider",
  "unregisterProvider",
  "registerEntryRenderer",
  "registerMessageRenderer",
  "appendEntry",
  "sendMessage",
  "sendUserMessage",
  "setSessionName",
  "getSessionName",
  "setLabel",
  "exec",
  "getActiveTools",
  "getAllTools",
  "setActiveTools",
  "getCommands",
  "getFlag",
  "setModel",
  "getThinkingLevel",
  "setThinkingLevel",
  "events",
] as const;

/**
 * A stable 12-hex digest of the present-capability set on the live `pi` object —
 * capability-ONLY (no version), so a bare `pi --version` `unknown`<->real flip
 * never churns it while a genuine host-surface change does. `events` is the only
 * non-function member (an `EventBus` object); every other member must be callable.
 * A missing member is `undefined` under jiti, so both checks reject it — exactly
 * the silent-`undefined` drift we want to catch.
 */
export function probeCapabilityFingerprint(pi: ExtensionAPI): string {
  const surface = pi as unknown as Record<string, unknown>;
  const present = PROBED_CAPABILITIES.filter((cap) => {
    const value = surface[cap];
    return cap === "events"
      ? typeof value === "object" && value !== null
      : typeof value === "function";
  });
  return createHash("sha256").update(present.join(",")).digest("hex").slice(0, 12);
}

/** Extract the header map from a `before_provider_headers` event, defensively. */
function extractHeaders(event: unknown): ObservedHeaders | undefined {
  const headers = (event as { headers?: unknown } | undefined)?.headers;
  if (typeof headers !== "object" || headers === null) return undefined;
  return headers as ObservedHeaders;
}

/** The active provider id from the request context, when observable. */
function readProvider(ctx: ExtensionContext): string | undefined {
  const provider = (ctx.model as { provider?: unknown } | undefined)?.provider;
  return typeof provider === "string" ? provider : undefined;
}

export interface L6SelfTestOptions {
  /** Injectable running-version reader (default: `pi --version`). Tests script it. */
  readVersion?: (pi: ExtensionAPI) => Promise<string>;
  /** Injectable capability-fingerprint probe (default: live `pi.*` probe). Tests script it. */
  readFingerprint?: (pi: ExtensionAPI) => string;
}

/**
 * Register the L6 identity self-test on `pi`: a `session_start` arm and a
 * `before_provider_headers` observer. All session state is in-memory in this
 * closure; the only persisted state is the verified-version marker under `~/.pi`.
 */
export function installL6SelfTest(pi: ExtensionAPI, options?: L6SelfTestOptions): void {
  const readVersion = options?.readVersion ?? readPiVersion;
  const readFingerprint = options?.readFingerprint ?? probeCapabilityFingerprint;

  let armed = false;
  let currentVersion = "unknown";
  let currentFingerprint = "";
  let sawFailure = false;
  let notified = false;
  let markedVerified = false;

  pi.on("session_start", async (): Promise<void> => {
    try {
      currentVersion = await readVersion(pi);
      currentFingerprint = readFingerprint(pi);
      const state = readJsonState(l6StatePath(), L6_STATE_SCHEMA, undefined);
      // Arm on a real version change (or a first run: no prior verified marker).
      // An "unknown" probe never arms VIA VERSION — drift can't be attributed to
      // a version we couldn't read. But a capability-fingerprint drift arms
      // REGARDLESS of the version: an upgrade that leaves `pi` off PATH still
      // moves the host surface, so the identity check runs even when the version
      // reads "unknown" (T-236's monitoring gap). A drift needs a prior
      // fingerprint to differ from; the first run has none, and the version/
      // first-run arm covers that case.
      const priorFingerprint = state?.verifiedFingerprint;
      const versionChanged =
        currentVersion !== "unknown" && state?.verifiedVersion !== currentVersion;
      const fingerprintChanged =
        priorFingerprint !== undefined && priorFingerprint !== currentFingerprint;
      armed = versionChanged || fingerprintChanged;
    } catch {
      // Best-effort: a self-test never interrupts session start.
      armed = false;
    }
  });

  // `before_provider_headers` is the last header-mutation point Pi exposes: its
  // type doc states it fires "after request headers are assembled, before the
  // provider HTTP call", and no later header event exists (only
  // `after_provider_response`, post-send). So the map seen here is the shaped,
  // about-to-be-sent identity. ASSUMPTION: Pi performs no further header mutation
  // between this event and the socket write; a UA set BELOW this layer (inside
  // pi-ai's transport) would be unobservable and could read as absent/stale — a
  // false FAIL, which is safe-direction (we never false-PASS a leak), per T-236.
  pi.on("before_provider_headers", (event, ctx): void => {
    if (!armed) return;
    try {
      const headers = extractHeaders(event);
      if (headers === undefined) return;
      const verdict = checkIdentity(readProvider(ctx), headers);
      if (verdict.ok) recordPass();
      else recordFailure(ctx, verdict);
    } catch {
      // A self-test must NEVER break the provider request path.
    }
  });

  function recordPass(): void {
    // A failure seen earlier this session keeps the marker un-advanced so the
    // next session re-arms; a clean-only session advances it and goes quiet.
    if (sawFailure || markedVerified) return;
    markedVerified = true;
    writeJsonState(l6StatePath(), {
      verifiedVersion: currentVersion,
      verifiedFingerprint: currentFingerprint,
      verifiedAt: Date.now(),
    });
  }

  function recordFailure(ctx: ExtensionContext, verdict: IdentityVerdict): void {
    if (markedVerified) {
      // Roll back a marker written by an earlier clean request this session so a
      // later break still re-arms the next session (an empty version and
      // fingerprint both mismatch any live probe).
      writeJsonState(l6StatePath(), {
        verifiedVersion: "",
        verifiedFingerprint: "",
        verifiedAt: Date.now(),
      });
      markedVerified = false;
    }
    sawFailure = true;
    if (notified) return; // fail loud once per session, not once per request
    notified = true;
    pi.appendEntry(L6_ENTRY_TYPE, {
      kind: "fail",
      piVersion: currentVersion,
      provider: verdict.provider,
      observedUserAgent: verdict.observedUserAgent,
      failures: verdict.failures,
      at: Date.now(),
    });
    ctx.ui.notify(
      `L6 identity self-test FAILED after Pi ${currentVersion} (${verdict.provider}): ` +
        verdict.failures.join("; "),
      "warning",
    );
  }
}
