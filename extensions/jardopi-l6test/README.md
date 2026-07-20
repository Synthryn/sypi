# jardopi-l6test

L6 first-party identity self-test after Pi upgrades. L6 -- present as the
provider's OFFICIAL client on subscription-OAuth requests, never as `jardopi` --
is the most security-sensitive law, and a Pi upgrade can silently break header
shaping (T-151: a hardcoded `claude-code/2.1.97` drifted stale after a Pi bump).
On `session_start` this extension reads the running Pi version (`pi --version`)
and probes the live `pi.*` capability surface, arming a self-test for the session
when either has drifted from the identity this box last verified (cached under
`~/.pi` -- L3). The capability fingerprint arms independently of the version, so
an upgrade that leaves `pi` off PATH -- where `pi --version` reads "unknown" and a
version-only trigger would stay dormant -- still fires the check. While armed it
passively observes the ACTUAL outgoing identity headers through Pi's
`before_provider_headers` event -- the last header-mutation point Pi exposes
(headers assembled, fired before the HTTP call), so it checks the emitted identity
rather than a copy of the provider extensions' shaping code, which L1 forbids
importing. It never mutates the request (a detector, not an enforcer).

Two invariants are checked per observed request: (1) universal -- no header name
or value may contain `jardopi` or `pi-coding-agent` (raw values are never
captured, so an auth token can't leak into the record); (2) per-provider -- when
jardopi shapes a first-party user-agent (anthropic `claude-code/<ver>`, kimi
`kimi-code-cli/<ver>`, xai `grok-cli/<ver>`), the observed UA must be present and
match that shape. MiniMax ships no bespoke UA (first-party OAuth client id only),
and anthropic API-key requests legitimately carry pi-ai's default `claude-cli`
UA, so both skip the UA-shape check while still enforcing the universal one.

A clean observation records the verified version silently (the state file is the
audit trail) and the next session goes quiet; a broken one -- an absent,
off-shape, or `jardopi`-leaking UA -- fires a `warning` notify plus an audit
entry and does NOT advance the marker, so the check keeps nagging until a clean
session passes. Deterministic, zero LLM, no tool on the model surface (L2); the
standing cost is one `pi --version` per session only until the current version
verifies.

The known-good first-party UA table and the pure verdict live in `reference.ts`;
the version-change trigger, live observation, and fail-loud path in `selftest.ts`.

**Reachability note:** the four provider extensions inject their user-agent at
request time inside their own code (L1 forbids importing them), and Pi exposes no
read-back of a registered provider's request-time headers -- but it DOES emit
`before_provider_headers` with the assembled header map, so the resolved identity
is genuinely observed, not reference-asserted. The one thing this cannot verify
is version CORRECTNESS (a well-formed but stale `claude-code/<old>` still matches
the shape) -- that would require re-running the provider's own resolver; the
shape/absence/leak checks are what an independent observer can honestly assert.
The check also fires only on a version or capability-surface change, so an
identity break introduced with no Pi change at all is out of scope by design (the
T-151 threat model).
