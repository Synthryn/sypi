/**
 * jardopi-l6test/reference — the L6 first-party identity reference table and the
 * pure verdict over an observed outgoing header map.
 *
 * L6 is the most security-sensitive law: on a subscription-OAuth provider
 * request every jardopi provider extension must present as that provider's
 * OFFICIAL first-party client — never as `jardopi` (nor `pi-coding-agent`). The
 * shaping itself lives inside each provider extension (jardopi-anthropic-billing,
 * jardopi-kimi-oauth, jardopi-minimax-oauth, jardopi-xai-oauth), which L1 forbids
 * this extension from importing. This module instead holds an INDEPENDENT record
 * of the known-good first-party User-Agent shape per provider plus a pure verdict
 * over the headers actually sent. Observed headers come from one of two seams
 * (see `selftest.ts`): Pi's `before_provider_headers` event for providers that
 * shape headers through Pi's pipeline, or core's identity witness for providers
 * whose extension builds headers inside its own SDK client BELOW that event —
 * either way the check measures the REAL emitted identity, not a copy of the
 * shaping code.
 *
 * A Pi upgrade is the trigger (a hardcoded `claude-code/2.1.97` once silently
 * broke on a Pi bump); this table is the yardstick the observed header is
 * measured against.
 *
 * Values are transcribed (never imported — L1) from the provider extensions' own
 * constants:
 *   anthropic   -> jardopi-anthropic-billing `getUserAgent()`  = `claude-code/<ver>`
 *   kimi-coding -> jardopi-kimi-oauth `KIMI_USER_AGENT`         = `kimi-code-cli/<ver>`
 *   xai         -> jardopi-xai-oauth `GROK_USER_AGENT`          = `grok-cli/1.0 (external, cli)`
 *   minimax     -> jardopi-minimax-oauth: no bespoke UA (first-party OAuth client id only)
 */

/**
 * Header-name/value substrings that must NEVER appear on a shaped request (L6).
 * Mirrors jardopi-anthropic-billing's own `IDENTITY_LEAKS`. pi-ai's own default
 * user-agents are `pi (...)` / `claude-cli/...`, so neither token can appear
 * unless a jardopi extension leaked it — the scan is precise (no false positive).
 */
export const BANNED_IDENTITY_TOKENS = ["jardopi", "pi-coding-agent"] as const;

/** An observed outgoing header map (Pi's `ProviderHeaders`; `null` = deletion). */
export type ObservedHeaders = Readonly<Record<string, string | null>>;

/**
 * Where an observed header map was captured. "pi-headers" is Pi's
 * `before_provider_headers` event; "witness" is core's identity-witness seam,
 * fed by a provider extension's own header injector.
 */
export type ObservationSeam = "pi-headers" | "witness";

/** One provider's expected first-party identity on the wire. */
export interface ProviderIdentity {
  /** Pi provider id (matches `ctx.model.provider`). */
  readonly provider: string;
  /** Human label used in messages. */
  readonly label: string;
  /**
   * The first-party User-Agent the provider extension must emit, as a
   * prefix-anchored pattern — the version is resolved per machine, so the exact
   * string is deliberately not pinned. `undefined` when the provider shapes no
   * bespoke UA (MiniMax ships only its first-party OAuth client id and lets
   * pi-ai default the UA); only the universal never-`jardopi` invariant applies.
   */
  readonly uaPattern: RegExp | undefined;
  /** The known-good UA shape, shown in messages when the pattern fails. */
  readonly expected: string;
  /**
   * The seam where this provider's wire identity is authoritatively
   * observable. "pi-headers": the extension shapes headers through Pi's
   * pipeline, so the `before_provider_headers` map IS the wire truth.
   * "witness": the extension builds headers inside its own SDK client BELOW
   * that event and publishes the real map via core's identity witness —
   * judging the pi-headers map for UA shape there would be a false FAIL
   * (the injector runs later). The universal never-`jardopi` scan applies at
   * every seam regardless.
   */
  readonly seam: ObservationSeam;
  /**
   * When present and it returns true for the observed headers, the per-provider
   * UA-shape check is skipped (the universal never-`jardopi` scan still runs).
   * anthropic shapes the Claude Code identity ONLY on OAuth tokens; an API-key
   * request (identified by an `x-api-key` header) legitimately carries pi-ai's
   * default `claude-cli/<ver>` UA, so asserting `claude-code/` there would be a
   * false positive.
   */
  readonly skipUaCheckWhen?: (headers: ObservedHeaders) => boolean;
}

/** Case-insensitive test for the presence of a header. */
export function hasHeader(headers: ObservedHeaders, name: string): boolean {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted && value !== null) return true;
  }
  return false;
}

/**
 * The four subscription-OAuth providers jardopi re-registers, each with the
 * exact first-party client it must present.
 */
export const IDENTITY_REFERENCE: readonly ProviderIdentity[] = [
  {
    provider: "anthropic",
    label: "Anthropic (Claude Code)",
    uaPattern: /^claude-code\/\d+\.\d+\.\d+/,
    expected: "claude-code/<version>",
    // jardopi-anthropic-billing drives its OWN @anthropic-ai/sdk client and
    // injects the UA into that client's defaultHeaders — below Pi's
    // `before_provider_headers` event, which therefore never sees the shaped
    // map. The wire truth arrives via core's identity witness.
    seam: "witness",
    // API-key requests pass through un-shimmed (an `x-api-key` in the witness
    // map — redacted value, name preserved — marks them).
    skipUaCheckWhen: (headers) => hasHeader(headers, "x-api-key"),
  },
  {
    provider: "kimi-coding",
    label: "Kimi Code",
    uaPattern: /^kimi-code-cli\/\d+\.\d+\.\d+/,
    expected: "kimi-code-cli/<version>",
    // Identity headers sit in the registered provider config, so Pi's own
    // pipeline assembles them and `before_provider_headers` is the wire truth.
    seam: "pi-headers",
  },
  {
    provider: "xai",
    label: "Grok CLI",
    uaPattern: /^grok-cli\/\d/,
    expected: "grok-cli/<version>",
    seam: "pi-headers",
  },
  {
    provider: "minimax",
    label: "MiniMax (Coding Plan)",
    uaPattern: undefined,
    expected: "(no bespoke UA; first-party OAuth client id only)",
    seam: "pi-headers",
  },
];

/** The reference entry for a provider id, if jardopi shapes that provider. */
export function referenceFor(provider: string | undefined): ProviderIdentity | undefined {
  if (provider === undefined) return undefined;
  return IDENTITY_REFERENCE.find((entry) => entry.provider === provider);
}

/** Case-insensitive `user-agent` lookup over an observed header map. */
export function findUserAgent(headers: ObservedHeaders): string | undefined {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "user-agent" && typeof value === "string") return value;
  }
  return undefined;
}

/** One header carrying a banned identity token. The raw value is deliberately
 * NOT captured — an auth header could hold a secret — only the name + which
 * token matched, which is all the evidence a fail-loud record needs. */
export interface BannedHit {
  readonly header: string;
  readonly token: string;
}

/** Every header whose name OR value carries a banned identity token (L6). */
export function scanForBannedIdentity(headers: ObservedHeaders): BannedHit[] {
  const hits: BannedHit[] = [];
  for (const [name, value] of Object.entries(headers)) {
    const haystack = `${name} ${value ?? ""}`.toLowerCase();
    for (const token of BANNED_IDENTITY_TOKENS) {
      if (haystack.includes(token)) hits.push({ header: name, token });
    }
  }
  return hits;
}

/** The verdict of one observed header map for one provider. */
export interface IdentityVerdict {
  readonly ok: boolean;
  readonly provider: string;
  /** The observed user-agent (not a secret), or `undefined` when absent. */
  readonly observedUserAgent: string | undefined;
  /** Human-readable failure reasons (empty iff `ok`). */
  readonly failures: string[];
  /** Whether a bespoke first-party UA shape was actually asserted for this run. */
  readonly checkedUa: boolean;
}

/**
 * Pure L6 verdict over an observed outgoing header map. Two independent checks:
 *
 *  1. Universal — NO header name/value may contain a banned identity token
 *     (`jardopi`/`pi-coding-agent`); this holds for every provider and every
 *     request, and never captures raw header values.
 *  2. Per-provider UA shape — when jardopi shapes a first-party UA for this
 *     provider AND `seenAt` is the seam where that provider's wire identity is
 *     authoritative, the observed `user-agent` must be present and match the
 *     expected prefix. A map from the wrong seam (anthropic via pi-headers,
 *     where the injector hasn't run yet), a provider with no bespoke UA
 *     (MiniMax), or a request the entry marks as un-shaped (anthropic API-key)
 *     skips this check.
 *
 * Deterministic; no I/O.
 */
export function checkIdentity(
  provider: string | undefined,
  headers: ObservedHeaders,
  seenAt: ObservationSeam,
): IdentityVerdict {
  const failures: string[] = [];
  const observedUserAgent = findUserAgent(headers);

  for (const hit of scanForBannedIdentity(headers)) {
    failures.push(`banned identity "${hit.token}" present in header "${hit.header}"`);
  }

  const reference = referenceFor(provider);
  let checkedUa = false;
  if (
    reference !== undefined &&
    reference.seam === seenAt &&
    reference.uaPattern !== undefined &&
    !(reference.skipUaCheckWhen?.(headers) ?? false)
  ) {
    checkedUa = true;
    if (observedUserAgent === undefined) {
      failures.push(
        `${reference.label}: expected user-agent ${reference.expected}, but none was sent`,
      );
    } else if (!reference.uaPattern.test(observedUserAgent)) {
      failures.push(
        `${reference.label}: user-agent "${observedUserAgent}" does not match expected ${reference.expected}`,
      );
    }
  }

  return {
    ok: failures.length === 0,
    provider: provider ?? "(unknown)",
    observedUserAgent,
    failures,
    checkedUa,
  };
}
