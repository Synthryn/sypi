# The command bar

A top-level user command must clear four criteria: a person starts it, no
shipped surface already reaches it, it opens something or does something, and
its name is the word a user would type. Everything else is an agent tool, a
profile field, or nothing.

Most harnesses accumulate sixty-odd commands whose descriptions make it
impossible to know where to start. The bar is what stops that here. It is a
routing decision, not a quality judgement: a capability that fails it is not
cut, it is put somewhere cheaper.

`tooling/commands/registry.json` enumerates every command and tool this
repository registers, each with its verdict against the bar.
`tooling/commands/scan.ts` is the gate that reads both. Adding a command without
a registry entry fails the gate. So does adding one whose recorded verdict does
not clear the bar.

## The four destinations

- **User command** - a name in the slash palette. Costs a user's attention on
  every session, forever. This is the scarce one.
- **Agent tool** - a name, description and parameter schema in the sealed
  prefix. Costs tokens on every request, forever. A domain exposes one tool
  with an `op` parameter for its distinct operations.
- **Profile field** - a value a user sets once. Costs nothing until read.
- **Nothing** - the behavior is on by default and needs no switch.

Each destination has a different currency. Routing to the wrong one spends the
wrong budget, and the two expensive budgets are the ones that never go down on
their own.

## The bar

A top-level user command must clear all four criteria. Each is answered `true`
or `false` in the registry, with one sentence saying why.

### B1 - human-initiated

A person decides when it runs. If the only caller that ever needs it is the
model, mid-turn, it is an agent tool.

The test: could this fire correctly while the user is away from the keyboard? If
yes, the model should be calling it, and a command is a second name for the same
capability.

### B2 - not already reachable

No shipped command already exposes it - as a board row, a key on a legend, or an
argument. A second name for a surface that already exists is an alias, and an
alias is declared as one rather than counted as a command.

The test: name the existing surface it would live on. If you can, it lives
there.

Two surfaces of the same domain are not a duplicate when their interaction
needs differ:
a centered board for standing state and an anchored monitor for work that is
streaming cannot be one mount, because the overlay would cover the transcript
the monitor exists to sit beside. B2 passes on that split.

### B3 - interactive or consequential

It opens a surface, or it performs an action that earns a receipt. A command
whose entire effect is "this value is now that value, silently, until changed"
is a profile field with a picker somewhere, not a name in the palette.

The test: after it runs, is there something to look at or something that
happened? "A setting moved" is neither.

### B4 - named for what it is

A user who wants the behavior would type that word, in full, without having
learned it first. One lowercase word. No abbreviation, no coinage, no name only
the author would reach for.

The test, and the only one that needs a person rather than a file: write the
sentence a user would say out loud to describe what they want, then check
whether the command name is a word in it.

**Migration beats novelty.** Where users arriving from another harness already
have a word for something, that word wins over a better one. This is why the
approval engine is `permissions` and will stay `permissions`. A name that is
merely familiar is a good name.

## Where a failure goes

| Fails | Goes to                                                                                                                                  |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| B1    | Agent tool, if the model needs it; otherwise nothing.                                                                                    |
| B2    | A row, key or argument on the surface that already covers it. Declare an alias only if the second word is one users genuinely reach for. |
| B3    | Profile field, surfaced wherever that domain's settings already are.                                                                     |
| B4    | Rename it, or fold it in as an argument of the command it belongs to.                                                                    |

## Aliases

An alias is a second name that resolves to a command already on the roster. It
is declared in the registry with `aliasOf`, and it does **not** count against
the budget - the palette shows one more word, but the user learns no new
concept.

An alias earns its place on exactly one ground: it is the word some population
of users already types. A synonym nobody asked for is not an alias, it is
clutter, and the gate cannot tell them apart - review carries that.

## Agent tools

The tool side has its own ceiling: one model-facing tool per domain with a
discriminated `op`. The bar adds one rule on top of it:

**An op the human drives is not on the model's schema.** If the only way that
operation is ever correctly invoked is a person looking at a surface and
choosing, its parameters and its share of the description are prefix cost paid
on every request for something the model must never do. Take it off the union;
the surface still has it.

The gate also budgets the aggregate surface in two deterministic currencies.
The shipped-tool ceiling counts the seven package-core definitions plus each
required registered domain exactly once. Dynamic renderer overrides do not add
a schema and do not count; optional tools are reported separately because they
are absent from the default install. The companion byte ceiling serializes each
actual core definition as canonical `{name, description, parameters}` JSON and
counts its UTF-8 bytes. Bytes are exact and provider-independent; they are not
presented as an exact tokenizer result.

## The budget

`tooling/commands/registry.json` carries a `budget` object. Its top-level `max`
and `raises` log govern counted commands. `budget.tools` records the shipped
tool-count `max`, the core `maxBytes`, and its own `raises` log. The gate fails
when any live count or canonical byte total exceeds its ceiling.

Raising a command or tool ceiling is a code diff that appends to the matching
`raises` log with a date, both resulting values, and a reason. The gate requires
the last entry to match the live ceiling. That is the whole enforcement
mechanism, and it is deliberately weak - nobody is stopped from raising it.
What it removes is the ability to grow either standing surface without anyone
noticing.

The `raises` log is also where growth is visible over time: the file is tracked,
so the number's whole history reads in one place instead of being reconstructed
from a year of diffs.

## Adding a command

1. Answer B1-B4. If any is `false`, route it per the table above and stop.
2. Add the entry to `tooling/commands/registry.json` with all four verdicts and
   a one-sentence `why`.
3. Run `npm run commands`. If the count now exceeds `max`, either the command is
   worth raising the budget for - append a `raises` entry saying so - or it is
   not, which is the answer the number exists to produce.

## What the gate checks, and what it cannot

Mechanical:

- every registered command and model-facing tool has a registry entry, and every
  entry that is not a recorded rejection has a live registration;
- a `kind: "command"` entry records all four verdicts as `true`;
- an alias names a command that exists;
- a rejection has no live registration, so a cut claimed on paper is a cut made
  in the tree;
- the counted command total stays within `budget.max`;
- required tools stay within `budget.tools.max`, while optional tools are
  reported separately;
- canonical package-core schema bytes stay within `budget.tools.maxBytes`, and
  the per-tool breakdown names the growth source.

Not mechanical: whether a `true` is honest. B4 in particular is a judgement
about a word, and the gate can only check that somebody wrote the judgement
down beside their name for it. Recording a verdict is what makes it arguable in
review; the alternative is that nothing was ever decided.

## Next

- [extensions-map.md](extensions-map.md) - which tier a new capability belongs
  in.
- [motion.md](motion.md) - the same kind of registry, for animation.
