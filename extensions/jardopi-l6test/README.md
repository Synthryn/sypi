# jardopi-l6test

L6 first-party identity self-test after Pi upgrades. L6 -- present as the
provider's OFFICIAL client on subscription-OAuth requests, never as `jardopi` --
is the most security-sensitive law, and a Pi upgrade can silently break header
shaping (a hardcoded `claude-code/2.1.97` drifted stale after a Pi bump).
On `session_start` this extension reads the running Pi version (`pi --version`)
and probes the live `pi.*` capability surface, arming a self-test for the session
when either has drifted from the identity this box last verified (cached under
`~/.pi`). The capability fingerprint arms independently of the version, so
an upgrade that leaves `pi` off PATH -- where `pi --version` reads "unknown" and a
version-only trigger would stay dormant -- still fires the check. While armed it
passively observes the ACTUAL outgoing identity headers at two seams, and each
provider's reference entry names which one carries its wire truth: Pi's
`before_provider_headers` event (headers assembled by Pi's pipeline, fired
before the HTTP call) for providers shaped through that pipeline, and core's
identity witness for providers whose extension injects headers inside its own
SDK client BELOW Pi's event -- jardopi-anthropic-billing publishes the exact
default-header map it hands `@anthropic-ai/sdk` (credential values redacted in
core), because judging the pi-headers map there produced a false FAIL: the
claude-code UA is set by an injector that event never sees. Either way the check
observes emitted identity rather than a copy of the provider extensions' shaping
code -- this extension can't import the provider extensions' own. It never mutates the request (a detector, not
an enforcer).

Two invariants are checked per observed request: (1) universal -- no header name
or value may contain `jardopi` or `pi-coding-agent` at either seam (raw values
are never captured, so an auth token can't leak into the record); (2)
per-provider -- when jardopi shapes a first-party user-agent (anthropic
`claude-code/<ver>`, kimi `kimi-code-cli/<ver>`, xai `grok-cli/<ver>`), the UA
observed at that provider's authoritative seam must be present and match that
shape. MiniMax ships no bespoke UA (first-party OAuth client id only), and
anthropic API-key requests legitimately carry the SDK's own default UA, so both
skip the UA-shape check while still enforcing the universal one. Unobservable is
NOT clean: when a witness-seam provider's requests keep flowing but its injector
publishes no observation, the self-test fails loud rather than silently passing,
and a pending witness blocks the verified marker from advancing.

A clean observation records the verified version silently (the state file is the
audit trail) and the next session goes quiet; a broken one -- an absent,
off-shape, or `jardopi`-leaking UA -- fires a `warning` notify plus an audit
entry and does NOT advance the marker, so the check keeps nagging until a clean
session passes. Deterministic, zero LLM, no tool on the model surface; the
standing cost is one `pi --version` per session only until the current version
verifies.

The known-good first-party UA table and the pure verdict live in `reference.ts`;
the version-change trigger, live observation, and fail-loud path in `selftest.ts`.

**Reachability note:** the four provider extensions inject their user-agent at
request time inside their own code (this extension can't import them). For providers
shaped through Pi's pipeline, `before_provider_headers` carries the assembled
map; for anthropic, whose extension drives its own SDK client below that event,
the injector itself publishes its default-header map through core's identity
witness -- so the resolved identity is genuinely observed at the injector level,
not reference-asserted. Two things remain outside an independent observer's
reach: version CORRECTNESS (a well-formed but stale `claude-code/<old>` still
matches the shape -- that would require re-running the provider's own resolver),
and mutations the SDK itself applies below its default-header map (covered by a
one-off live capture, not this test).
The check also fires only on a version or capability-surface change, so an
identity break introduced with no Pi change at all is out of scope by design.
