/**
 * jardopi-l6test/selftest — arm on a Pi version change, then observe the live
 * outgoing identity and fail loud if L6 shaping broke.
 *
 * The trigger reuses two signals: on `session_start` we read the running
 * Pi version (`pi --version`) AND probe the live `pi.*` capability surface,
 * comparing both against the identity this box last verified clean, cached under
 * `~/.pi` (L3). A changed version, a drifted capability fingerprint, or a first
 * run ARMS the self-test for the session. The fingerprint arms INDEPENDENTLY of
 * the version, so an upgrade that leaves `pi` off PATH — where `pi --version`
 * reads "unknown" and the old version-only trigger stayed dormant — still fires
 * the identity check, because a Pi upgrade moves
 * the capability surface. We deliberately re-probe here rather than read
 * jardopi-versiondrift's cache: L1 forbids importing it, and its cache
 * re-baselines every `session_start`, so an unlucky load order would race our
 * read — our own probe is order-independent. The fingerprint is capability-only
 * (no version), so a bare `unknown`<->real version flip never churns it.
 *
 * While armed, the test observes two seams, and each provider's reference
 * entry (`reference.ts`) names which one carries its wire truth: a passive
 * `before_provider_headers` listener sees the headers Pi's own pipeline
 * assembled (fired after the headers are built, before the HTTP call), and a
 * core identity-witness subscription sees the default-header map a provider
 * extension's OWN SDK client was handed — the injector layer BELOW Pi's
 * event, where jardopi-anthropic-billing sets its UA (judging the pi-headers
 * map there was a false FAIL). We never mutate either — this is a detector,
 * not an enforcer. The pure verdict lives in `reference.ts`. A clean observation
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
import {
  type IdentityObservation,
  onIdentityObservation,
  readJsonState,
  stateDir,
  writeJsonState,
} from "../../core/index.ts";
import {
  checkIdentity,
  type IdentityVerdict,
  type ObservedHeaders,
  type ProviderIdentity,
  referenceFor,
} from "./reference.ts";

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
  /** The last request context seen, for notifying on ctx-less witness events. */
  let lastCtx: ExtensionContext | undefined;
  /**
   * Witness-seam providers with an in-flight request whose injector hasn't
   * published its identity observation yet (fail-closed bookkeeping).
   */
  const awaitingWitness = new Set<string>();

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
      // reads "unknown". A drift needs a prior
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

  // `before_provider_headers` fires "after request headers are assembled,
  // before the provider HTTP call" — the wire truth for providers that shape
  // headers through Pi's pipeline (reference seam "pi-headers"). For a
  // "witness"-seam provider the injector runs BELOW this event inside the
  // extension's own SDK client, so this map is judged for the universal
  // never-`jardopi` invariant only (checkIdentity skips the UA-shape check on
  // a seam mismatch); the shaped identity arrives via the witness
  // subscription instead. This event still marks that a request is in flight,
  // which drives the fail-closed unobservability check below.
  pi.on("before_provider_headers", (event, ctx): void => {
    if (!armed) return;
    try {
      lastCtx = ctx;
      const provider = readProvider(ctx);
      const reference = referenceFor(provider);
      if (reference?.seam === "witness") {
        // The injector publishes its observation while building the SDK
        // client — strictly after this event fires for the same request. So a
        // PREVIOUS request still pending here means the injector never
        // published: the wire identity is unobservable, which must fail loud
        // rather than silently pass (a broken seam is indistinguishable from
        // a broken identity to an honest observer).
        if (awaitingWitness.has(reference.provider)) {
          recordFailure(ctx, unobservableVerdict(reference));
        }
        awaitingWitness.add(reference.provider);
      }
      const headers = extractHeaders(event);
      if (headers === undefined) return;
      const verdict = checkIdentity(provider, headers, "pi-headers");
      if (verdict.ok) recordPass();
      else recordFailure(ctx, verdict);
    } catch {
      // A self-test must NEVER break the provider request path.
    }
  });

  // The injector-level seam: a witness-seam provider extension publishes the
  // default-header map it actually handed its SDK client (credential values
  // redacted in core). This is the map `before_provider_headers` cannot see.
  onIdentityObservation((observation: IdentityObservation): void => {
    if (!armed) return;
    try {
      awaitingWitness.delete(observation.provider);
      const verdict = checkIdentity(observation.provider, observation.headers, "witness");
      // No ctx flows through the witness seam; the pi-headers event for the
      // same request fired just before, so `lastCtx` carries the notify. When
      // no such event ever fired, the audit entry still records the failure
      // and the un-advanced marker re-arms the next session.
      if (verdict.ok) recordPass();
      else recordFailure(lastCtx, verdict);
    } catch {
      // Same contract as above: never break the provider request path.
    }
  });

  function recordPass(): void {
    // A failure seen earlier this session keeps the marker un-advanced so the
    // next session re-arms; a clean-only session advances it and goes quiet.
    if (sawFailure || markedVerified) return;
    // A witness-seam request is still awaiting its injector observation:
    // advancing the marker now could verify a session whose wire identity was
    // never actually observed (fail-closed — the observation moments later
    // advances it instead).
    if (awaitingWitness.size > 0) return;
    markedVerified = true;
    writeJsonState(l6StatePath(), {
      verifiedVersion: currentVersion,
      verifiedFingerprint: currentFingerprint,
      verifiedAt: Date.now(),
    });
  }

  function recordFailure(ctx: ExtensionContext | undefined, verdict: IdentityVerdict): void {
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
    ctx?.ui.notify(
      `L6 identity self-test FAILED after Pi ${currentVersion} (${verdict.provider}): ` +
        verdict.failures.join("; "),
      "warning",
    );
  }
}

/**
 * Fail verdict for a witness-seam request whose injector never published an
 * identity observation. Unobservable is NOT clean: the shaping code may have
 * silently decoupled from the seam (the exact failure mode this replaces).
 */
function unobservableVerdict(reference: ProviderIdentity): IdentityVerdict {
  return {
    ok: false,
    provider: reference.provider,
    observedUserAgent: undefined,
    failures: [
      `${reference.label}: no identity observation was published for the previous request` +
        ` — the wire identity is unobservable`,
    ],
    checkedUa: false,
  };
}
