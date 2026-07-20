# jardopi-versiondrift

Makes Pi host-version drift visible. Pi versions differ across machines, and
because extensions load as TypeScript under jiti, a named import of an export a
given Pi lacks silently resolves to `undefined` -- the calling jardopi extension
then no-ops with no error. On each `session_start` this extension probes the
live `pi.*` surface the jardopi extensions rely on (a `typeof` check per
capability, never assuming an export exists), reads the running version from
`pi --version`, and compares against the probe this machine last saw (cached
under `~/.pi`, never the repo -- L3). When the version or capability set has
drifted it surfaces a single-line banner: `info` for a plain version bump,
`warning` when an expected capability is absent (the silent-`undefined` risk).
An unchanged host stays silent -- the cached probe is reused, so the standing
cost is one banner line only when something moved. Deterministic, no LLM, no
per-turn cost, and no tool on the model surface (L2). The reusable probe shape
lives in `probe.ts` (`HostProbe`, `EXPECTED_CAPABILITIES`) for the identity self-test to build on.
