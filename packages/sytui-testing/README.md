# @sytui/testing

Owns deterministic scenarios, replay, evidence hashes, structural diffs, golden
authorization, and later headless host helpers. Tests use injected time,
routes, capabilities, and external results rather than ambient process state.

P0-05 provides a pure scenario loader and replay projection. It validates the
closed `scenarios:0.2` contract, canonicalizes one stable identity, advances a
virtual clock, consumes a seeded PRNG, records all six event kinds, and routes
every event through an optional injected replay target without opening a
terminal or sleeping. Evidence is emitted only when the target supplies a
class-specific observation; otherwise the class is recorded as unavailable.
The target receives a frozen scenario context containing contract, seed,
Unicode/theme profile, route, and capability identities.

Golden updates require a non-empty reason, the exact contract revision, a
profile version, and an explicit reviewed diff. Use `npm run golden:update --
--input ... --output ... --reason ... --contract scenarios:0.2 --profile ...
--reviewed-diff` from this package; the command prints the readable diff and
refuses incomplete authorization.

P0-07 also provides a deterministic evidence-localization suite. It runs
isolated semantic, cell/layout, and encoder/session mutations, records the
first changed evidence layer, and rejects unrelated golden churn. The suite
requires at least 28 of 30 seeded defects to localize correctly.
