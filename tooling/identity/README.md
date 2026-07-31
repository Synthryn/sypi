# tooling/identity

Identity-drift detection for the subscription logins. Every one of them
presents as a provider's own first-party client, and those clients keep
shipping. A version or a client id frozen here goes stale silently, and the
first symptom a user sees is a refused request — so this watches the presented
identity against what the real client actually is.

**Distinct from the upstream-changelog watch.** That reads release notes; this
compares the literals this project puts on the wire against the client
installed on the machine. A changelog can announce a rotated client id without
anyone updating the literal, which is precisely the gap this closes.

**This code changes no literal.** It reports, and a human re-derives. A pin
that moved is reported as drift even when the pin was never externally
confirmed, with the remedy stated as "re-derive it", never "re-pin it" — the
whole point of a wire literal is that it is not edited casually.

- `registry.ts` declares every identity and its fields, importing the shipped
  literals rather than restating them, so an entry cannot drift from the code
  it watches. Each field either names a probe for the installed client or
  states why no client can be read; the suite fails on a field with neither,
  and on any identity-bearing extension with no entry at all.
- `installed.ts` reads the real clients: a version command, a published
  package's own manifest, a client's home directory, or a literal lifted out
  of a source file when the constant is module-private. Every probe treats an
  absent client as the normal case.
- `samples.json` records what someone observed the real client sending, with
  where it came from, when, and whether anyone actually confirmed it.
  It lives in the repository rather than in per-machine state: a fresh
  checkout must be able to compare, and changing a record is a reviewed edit.
- `check.ts` is the decision table, pure and fully tested: installed client
  first, then a verified record, then a record that only pins the literal,
  then a stated reason. `unchecked` is a reported status, never a silence.
- `state.ts` holds the singleton (`<sypi>/identity-drift.json`) with the last
  run, what it found, and the cadence, plus the same session-start staleness
  probe shape the upstream watch uses.
- `cli.ts` is the front door. `npm run identity` runs the deterministic gate
  used by `npm run check`: it compares shipped literals with repository pins,
  never probes installed clients, and never writes product state. The
  operational `tsx tooling/identity/cli.ts check` command also compares any
  installed clients and records check cadence in product state. `record` and
  `staleness` maintain those observations.
