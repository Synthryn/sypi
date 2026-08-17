# @sytui/testing

Owns deterministic scenarios, replay, evidence hashes, structural diffs, golden
authorization, and later headless host helpers. Tests use injected time,
routes, capabilities, and external results rather than ambient process state.

P0-05 provides a pure scenario loader and replay projection. It validates the
closed `scenarios:0.2` contract, canonicalizes one stable identity, advances a
virtual clock, consumes a seeded PRNG, records all six event kinds, and emits
the nine evidence classes without opening a terminal or sleeping.

Golden updates require a non-empty reason, the exact contract revision, and a
profile version. Use `npm run golden:update -- --input ... --output ...
--reason ... --contract scenarios:0.2 --profile ...` from this package; the
command refuses incomplete authorization.
