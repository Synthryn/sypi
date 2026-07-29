# edit — the edit benchmark

A fixture corpus and a scorer for edit tools. It answers one question with no
human in the loop: given a task and a tree, does the tool leave the tree the way
a correct edit would — and what did it cost in round-trips and wrong turns to get
there.

## Run

```bash
npm run bench:edit                    # deterministic: replays each case's recorded solution, no model, no credits
EDIT_BENCH_LIVE=1 npm run bench:edit  # adds the model candidates — REAL API CALLS
EDIT_BENCH_MODEL=<provider/model-id> npm run bench:edit
EDIT_BENCH_JSON=1 npm run bench:edit   # machine-readable instead of the table
EDIT_BENCH_ONLY=<case-id> npm run bench:edit
EDIT_BENCH_MAX_CALLS=40 EDIT_BENCH_CASE_MS=120000 npm run bench:edit  # the per-case caps
```

Options are env vars, not flags: the bench runs through vitest, which owns argv.

**A default run measures nothing.** Every number it prints comes from
replaying recorded solutions, and the report says so in its own footer. Live
measurements are owner-authorized runs recorded under `results/`; the first
is `results/2026-07-29-live-1.json`.

## Corpus

One directory per case under `corpus/`:

| file        | what it is                                                                                |
| ----------- | ----------------------------------------------------------------------------------------- |
| `input/`    | the tree as the task starts                                                               |
| `expected/` | the tree a correct edit produces — the ground truth, hand-authored                        |
| `prompt.md` | what the model is asked, in task words                                                    |
| `case.json` | repo, category, difficulty, `expectedKinds`, why the case exists, and a recorded solution |

`prompt.md` never names an edit kind. Naming one hands over the answer to the
question the benchmark exists to ask, and the corpus validator fails a prompt
that does.

The recorded solution in `case.json` is validated against the shipped edit
schema, not a copy of it, and the gate asserts it still produces `expected/`
exactly. So a schema or resolver change that breaks a case fails `npm run check`
rather than quietly rotting the benchmark.

Fixtures span more than one repository shape - `repo` names which one a case
draws from - so a result is never an artifact of a single tree's layout or
language, and the gate asserts the corpus keeps at least two.

Cases are drawn from real editing situations, several of them from failures this
project actually had: an ambiguous anchor that resolved to the wrong occurrence
and deleted closing lines out of three components; a relaxed match on an indented
tree block inside a code fence that duplicated the block and ate its closing
fence; a missing file that dead-ended because no reachable tool could create one.
Each case's `why` records the situation it encodes.

## Scoring

Ported methodology, one deliberate deviation. Prior art formats both trees with a
code formatter before comparing, which neutralises layout differences. There is
no formatter here that runs as a library, so comparison happens on normalised
text instead and the tier is reported rather than folded away:

- **exact** — byte equality after line endings are normalised.
- **whitespace** — the content is right and only whitespace differs (trailing
  whitespace, blank-line runs, indentation). A pass, and a different result from
  `exact`.
- **mismatch** — anything else, including a missing file or a stray extra file. A
  candidate that leaves a `.orig` behind did not make the edit that was asked for.

Indentation is not forgiven silently: a `whitespace` pass still carries the mean
indent distance of the lines that moved, so a candidate that gets the text right
and the layout wrong is visible in the table.

## What a case is allowed to spend, and to touch

A candidate gets a throwaway copy of `input/` and nothing else. The corpus is
read-only to a run, and that is asserted rather than assumed: the tree is
fingerprinted by content hash before the matrix starts and re-checked after
every case, so a candidate that writes into the fixtures fails the run by name
instead of silently rewriting the ground truth the remaining cases are scored
against. The first live run had no such check and left scratch files inside a
case's `input/`, which then rode into a commit.

Both model candidates run each case under two caps, because a looping model has
no natural end and a case killed from outside reports nothing at all:

| cap                    | default | what it bounds                      |
| ---------------------- | ------- | ----------------------------------- |
| `EDIT_BENCH_MAX_CALLS` | 40      | tool calls one case may spend       |
| `EDIT_BENCH_CASE_MS`   | 120000  | wall time one case may spend, in ms |

A case that reaches either is stopped and still scored on the tree it left,
carrying the cap it hit, and the report lists it under `exhausted`. So a
candidate that cannot finish costs its own budget and produces a result, rather
than starving the cases behind it. The defaults leave a working session well
over twice the calls the worst candidate of the first live run needed; a run
prints the caps it was made under, since calls per case only reads against them.

## Why a call failed

A failed-call count cannot be read. The first live run recorded sixty of them
across nine cases and could not say whether the model sent malformed arguments,
tripped schema validation, or simply could not do the task — its worst case
spent twenty calls, seventeen failed, and left `notes` empty and `kindsUsed`
empty. That empty `kindsUsed` is the symptom, not a clean bill: no call ever
parsed far enough for a kind to be read off it, so the `wrongKind: 0` beside it
measured nothing.

So every failed call now carries three things, bounded:

| field     | what it is                                                   | bound                      |
| --------- | ------------------------------------------------------------ | -------------------------- |
| `args`    | the arguments **as the model sent them**, before validation  | 1500 characters, head      |
| `error`   | the rejection verbatim, as the model was shown it            | 800 characters, head       |
| `context` | the assistant text and reasoning immediately before the call | 12 lines / 800 chars, tail |

A bound that cuts says in the text how much it took. `args` and `error` keep
their front — an envelope's shape and a message's point are both at the front —
and `context` keeps its end, since the lines nearest the call are the ones that
explain it. The context comes from the assistant message the call came from, cut
at the call itself: blocks after it belong to a sibling call in the same message.

A case keeps its first ten failures in full; `failedCalls` still counts every
one, so nothing about _how many_ is lost. A looping model repeats one failure,
which is why the tail is the part dropped rather than the head.

The table prints one line per case. The full record is in the JSON report only
(`EDIT_BENCH_JSON=1`), which is what an owner-authorized run saves under
`results/`. **`results/` is tracked, not gitignored** — anything saved there is
committed deliberately, and a raw dump contains corpus file contents and
model-authored text. Curate it before committing it.

An unbounded transcript would be a different feature with different storage and
disclosure questions attached, and is not what this is.

## What it measures

Per case: match tier, indent distance, lines and characters changed, tool calls
spent (round-trips), edits sent, kinds used, failed calls with their detail, and
wall time.

Aggregated per candidate: success rate, exact rate, **wrong-kind rate**, mean
calls per case, mean edits per case, mean indent distance, failed-call rate.

**Wrong-kind rate is the headline.** The declared test model is deliberately not
a frontier model, and the stated risk of a single fat union is that a cheap model
picks the wrong member of it. A case declares the kinds a minimal correct
solution uses; any other kind the candidate reaches for is a wrong kind, counted
per case rather than per call — a wrong pick the schema rejects and the model
retries is still a model that could not read the union.

Only a model candidate can move this number. The deterministic candidate scores
zero on it by construction, for reasons that have nothing to do with a model.

## Candidates

A candidate is anything that can be handed a case and a working directory and
report the calls it made (`candidates.ts`). Three ship:

- **recorded** — replays the case's recorded solution through the real
  resolve-and-commit path with no model. Deterministic, spends nothing, and is
  the candidate the gate asserts on. It measures the implementation, never the
  model.
- **unified-model** — a live model with the one union edit tool, plus `read`.
- **builtin-model** — the same model with the host's own edit and write tools,
  as a round-trip baseline.

Both model candidates are **provisional and uncalibrated** — they are written to
be one command away, not tuned against a real run. Two known gaps: the tool
definition they hand the model is built here rather than imported, because the
edit domain is deliberately not registered in the runtime manifest yet (point it
at the registered tool once it is); and the baseline is the host's built-in
tools, not the three extensions the union's schema-size figure was measured
against. Adding that third shape is the next candidate to write.

## What runs in the gate

`corpus.test.ts` — fixture integrity, every recorded solution still solving its
case exactly, and the scorer's own behaviour. No model, no network, no credits.

`edit.bench.ts` is the benchmark run and is never collected by `npm run check`;
the `.bench.ts` suffix keeps it to `npm run bench` and `npm run bench:edit`.
