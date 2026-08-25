# Philosophy

SyPi is a coding agent built so a person can see what it is doing and what it
is allowed to do. Five decisions follow from that design. Each decision is
enforced in the repository.

**The repository stays separate from product state.** Product state lives under
`~/.sypi`, or under `SYPI_CODING_AGENT_DIR`. The only in-repository path SyPi
reads is a `.sypi/` directory created in a trusted project.
`spec/state-layout.md` names every path SyPi writes.

**Unrequested capabilities add no core cost.** Core ships compiled into the
product. Everything else is an extension. An uninstalled extension is never
resolved or imported, and contributes no tool schema or prompt text to a
request. A registered tool contributes its schema on every turn.

**Standing surfaces have ceilings.** Commands and core tool schema bytes are
counted against recorded maximums in `tooling/commands/registry.json`. Raising
a ceiling is a tracked diff with a date and a reason, so growth is visible in
one file instead of a year of history. `site/docs/build/command-bar.md` states the bar.

**A domain does not reach sideways.** An extension imports core, never a
sibling extension. Behavior moves into core after its second consumer, not
before its first. `npm run boundaries` fails the build on a violation.

**A contract that outsiders depend on is versioned.** Each file in `spec/`
carries a revision and a hash in `spec/manifest.json`. Changing normative
content bumps the revision. Fixing a typo re-locks the hash with a stated
reason and leaves the revision alone, so a downstream reader who diffs
revisions sees only real changes.

SyPi is distributed under MIT. Required third-party attribution is preserved in
[`LICENSE`](https://github.com/Synthryn/sypi/blob/master/LICENSE) and
[`THIRD-PARTY-NOTICES`](https://github.com/Synthryn/sypi/blob/master/THIRD-PARTY-NOTICES).

## Next

- [`Command and tool design`](../build/command-bar.md) - what earns a command, a tool, or
  neither.
- [`Extension architecture`](../build/extension-architecture.md) - how the tiers and the catalog fit
  together.
- [`spec/README.md`](https://github.com/Synthryn/sypi/blob/master/spec/README.md) - what counts as a contract.
