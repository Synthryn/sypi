/**
 * jardopi-l6test/selftest — arm on a Pi version change, then observe the live
 * outgoing identity and fail loud if L6 shaping broke (T-236).
 *
 * The trigger reuses the T-235 version-change signal: on `session_start` we read
 * the running Pi version (`pi --version`) and compare it against the version at
 * which this box last verified a clean identity, cached under `~/.pi` (L3). A
 * change (or a first run) ARMS the self-test for the session. We deliberately
 * re-probe `pi --version` rather than read jardopi-versiondrift's cache: L1
 * forbids importing it, and its cache re-baselines every `session_start`, so an
 * unlucky load order would race our read — our own probe is order-independent.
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
import { join } from "node:path";
import { Type, type Static } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readJsonState, stateDir, writeJsonState } from "../../core/index.ts";
import { checkIdentity, type IdentityVerdict, type ObservedHeaders } from "./reference.ts";

/** The Pi version at which live L6 identity was last verified clean on this box. */
const L6_STATE_SCHEMA = Type.Object({
  verifiedVersion: Type.String(),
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
}

/**
 * Register the L6 identity self-test on `pi`: a `session_start` arm and a
 * `before_provider_headers` observer. All session state is in-memory in this
 * closure; the only persisted state is the verified-version marker under `~/.pi`.
 */
export function installL6SelfTest(pi: ExtensionAPI, options?: L6SelfTestOptions): void {
  const readVersion = options?.readVersion ?? readPiVersion;

  let armed = false;
  let currentVersion = "unknown";
  let sawFailure = false;
  let notified = false;
  let markedVerified = false;

  pi.on("session_start", async (): Promise<void> => {
    try {
      currentVersion = await readVersion(pi);
      const state = readJsonState(l6StatePath(), L6_STATE_SCHEMA, undefined);
      // Arm on a real version change (or a first run: no prior verified marker).
      // An "unknown" probe never arms — drift needs an attributable version.
      armed = currentVersion !== "unknown" && state?.verifiedVersion !== currentVersion;
    } catch {
      // Best-effort: a self-test never interrupts session start.
      armed = false;
    }
  });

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
    writeJsonState(l6StatePath(), { verifiedVersion: currentVersion, verifiedAt: Date.now() });
  }

  function recordFailure(ctx: ExtensionContext, verdict: IdentityVerdict): void {
    if (markedVerified) {
      // Roll back a marker written by an earlier clean request this session so a
      // later break still re-arms the next session.
      writeJsonState(l6StatePath(), { verifiedVersion: "", verifiedAt: Date.now() });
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
