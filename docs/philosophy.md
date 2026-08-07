# Philosophy

SyPi is a coding agent built so a person can see what it is doing and what it
is allowed to do. Five decisions follow from that, and each one is enforced
somewhere you can read.

**Your repository stays yours.** Product state lives under `~/.sypi`, or under
`SYPI_CODING_AGENT_DIR`. The one in-repo path SyPi ever reads is a `.sypi/`
directory you created yourself in a project you trusted. `spec/state-layout.md`
names every path SyPi writes.

**A capability you did not ask for costs you nothing.** Core ships compiled
into the product. Everything else is an extension, and an extension you have
not installed is never resolved, never imported, and contributes no tool schema
and no prompt text to a request. A registered tool costs its schema on every
turn, forever.

**Standing surfaces have ceilings.** Commands and core tool schema bytes are
counted against recorded maximums in `tooling/commands/registry.json`. Raising
a ceiling is a tracked diff with a date and a reason, so growth is visible in
one file instead of a year of history. `docs/command-bar.md` states the bar.

**A domain does not reach sideways.** An extension imports core, never a
sibling extension. Behavior moves into core after its second consumer, not
before its first. `npm run boundaries` fails the build on a violation.

**A contract that outsiders depend on is versioned.** Each file in `spec/`
carries a revision and a hash in `spec/manifest.json`. Changing normative
content bumps the revision. Fixing a typo re-locks the hash with a stated
reason and leaves the revision alone, so a downstream reader who diffs
revisions sees only real changes.

SyPi is distributed under MIT. Required third-party attribution is preserved in
[`LICENSE`](../LICENSE) and [`THIRD-PARTY-NOTICES`](../THIRD-PARTY-NOTICES).

## Next

- [`command-bar.md`](command-bar.md) - what earns a command, a tool, or
  neither.
- [`extensions-map.md`](extensions-map.md) - how the tiers and the catalog fit
  together.
- [`../spec/README.md`](../spec/README.md) - what counts as a contract.
