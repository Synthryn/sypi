# tooling/upstream

The standing upstream-changelog watch. A weekly review reads
every upstream release since the last recorded one, sweeps its bullets into
`provider` / `oauth` / `protocol` / `security` (an unexplained dependency bump
counts as `security` until checked), and rolls everything else up as one
skip-count line per version — never silence, never line-by-line.

**This code makes no adopt/decline/defer call.** `triage.ts` only sweeps
bullets into buckets (mechanical, tested). The actual decision is recorded
through `state.ts`'s `recordDecision`, which requires a non-blank `rationale`
on every row regardless of `decision` — a "no" is written the same as a
"yes". `review.ts`'s `unrecordedCandidates` is the visibility mechanism: a
triaged bullet with no matching row stays on that list until someone decides.

- `repo.ts` derives upstream's `owner/repo` slug from the vendoring baseline
  in `packages/UPSTREAM.md`. Fork manifests are not a source of truth because
  their repository fields are rewritten on every vendor pass.
- `changelog.ts` parses upstream's `## [x.y.z]` / `### Heading` / `- bullet`
  CHANGELOG shape and diffs versions against the last-reviewed one.
- `fetch.ts` is the one network-touching seam: it loads upstream's live
  changelog and reports any fetch failure. It never substitutes the vendored
  local copy, which is current only as of the last vendor pass.
- `state.ts` holds the singleton pointer (`<sypi>/upstream-watch.json`) and
  the per-version decision-row files (`<sypi>/upstream-watch/<version>.json`),
  using the shared state layout.
- `staleness.ts` is the mechanical backstop: a pure decision plus a thin
  runner a `session_start` hook can call, warning once past 10 days since the
  last recorded review.
- `schedule.ts` is the wiring seam the scheduler extension reads on
  `session_start`, in this checkout only: checkout detection, the
  weekly-review cron seed (written only when absent; cadence from the
  singleton's `cadenceCron`, Monday 09:00 until a review records one), and
  the staleness probe. The seeded prompt drives `cli.ts` end to end and
  embeds the checkout root, never the upstream slug.
- `cli.ts` is the operational front door (`tsx tooling/upstream/cli.ts
<derive-repo|fetch|pending|record|mark-reviewed|staleness>`) for the weekly
  review turn to drive, since this domain does not register a model-facing
  tool of its own.
