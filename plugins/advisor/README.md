# Advisor (optional)

`@synthryn/sypi-advisor` is separately installed; core neither imports nor bundles it. It gives the main agent a
second opinion from a **separately configured model**: a bounded summary of the current turn goes to the
advisor, the advice comes back as a card for you and as context for the main agent.

## What it adds

| Surface                          | What it does                                                                                                                                                                                                                           |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/advisor ask <question>`        | You ask the advisor. The card shows the question, the advice and what was sent; the advice also lands in the conversation, so the main agent sees it on its next request.                                                              |
| `/advisor on` · `off` · `status` | Switch auto mode for this session (it survives a restart) or show the switch, the consults used and the token budget.                                                                                                                  |
| `advisor.consult` (model tool)   | The main agent asks for advice with `question` and an optional `plan`. Per-tool consent applies like for every package tool. The result is a structured advice card; the text is **untrusted context to weigh**, never an instruction. |
| Request hooks                    | Record the recent conversation and the tool calls of the turn (in memory, bounded) for the summary. In auto mode they also hold a risky call or add one short instruction. With auto mode off they change nothing.                     |

### What is sent

Only what fits `summaryBytes` (default 12 000 bytes): the last `recentMessages` messages (default 6), this
turn's tool activity (one line per call), your `plan`, and the working-tree diff (`git diff HEAD`, at most
`diffBytes`, run without any repository-configured program). Credentials that look like keys, bearer
tokens or `password=…` are replaced by `[redacted]` before anything leaves. The card lists what went in.

### Auto mode (off by default)

`/advisor on` makes the hooks act, in the main agent's turn:

- after `autoAfterToolCalls` tool calls (default 8) without a consult, the next model request carries one
  short instruction to call `advisor.consult`;
- before a **risky** call (an edit/write/command matching `riskyPatterns`: secrets, lock files,
  migrations, auth, CI, `rm -rf`, `git push`, …), `riskyEdits: "hold"` (default) refuses that one call once
  per turn with a policy denial and tells the model to consult first; `"nudge"` only reminds; `"off"`
  ignores risky calls.

`cadence` chooses when the reminder fires: `tool-calls` (default, the rule above), `turn` (one reminder at
the first model request of every turn) or `every-n-turns` (the first turn of each `everyN`, default 3,
turns); risky-call handling applies under every cadence. Reminders are queued per turn, at most one per
kind; `maxNotes` (default 1) caps how many go into one model request and the rest wait for the next one.
With `evictStale` (default on) a queued reminder is dropped when a consult happened after it was queued
(and a reminder never survives its turn). With auto mode off none of this changes anything.

**Loop guard:** at most `maxConsultsPerTurn` consults per turn (default 2); further calls get a plain card
saying so and no provider call is made. **Token budget:** `tokenBudget` estimated tokens (bytes / 4,
question plus summary plus advice) per session (default 60 000); past it the advisor is not asked.

## Configure

1. Install `sypi-advisor-0.1.0.tgz` (see [managed installation](../../docs/plugin-installation.md)).
2. Pick the advisor model. The package never chooses a provider; you bind one as a **child role** in the
   profile (`pluginConfiguration.local.hostChildWork.roles`), one entry per contribution:

   ```json
   {
     "origin": "local:sypi-advisor",
     "packageId": "advisor",
     "contributionId": "consult",
     "roleId": "advisor",
     "revision": "1",
     "label": "Second opinion",
     "credentialReference": "<provider credential>",
     "modelReference": "<model>",
     "effort": null,
     "instructions": "Advise only; be concise.",
     "tools": [],
     "fileGrantIds": []
   }
   ```

   Repeat it with `"contributionId": "advisor"` for `/advisor ask`. `tools: []` keeps the advisor
   read-nothing; it only sees the summary.

3. Optional settings (Settings → Plugins → Package settings → Advisor settings, `origin: local:sypi-advisor`, `packageId: advisor`):
   `role`, `auto`, `autoAfterToolCalls`, `cadence`, `everyN`, `evictStale`, `maxNotes`, `reviewMode`, `immuneTurns`, `continueSeverity`, `collapsedLines`, `riskyEdits`, `riskyPatterns` (regular expressions tested against
   `"<kind> <target>"`, e.g. `edit .env`), `maxConsultsPerTurn`, `tokenBudget`, `recentMessages`,
   `summaryBytes`, `diffBytes`. Unknown or out-of-range values are refused, not guessed.

## Review at turn end

`reviewMode: "agent-end"` (default `off`) has the advisor review a turn when the agent is about to stop, once per
turn and only if the turn used tools and no consult already happened. The review costs one advisor call within
`tokenBudget`. The first `immuneTurns` turns of a session (default 3) are skipped. The advisor opens with
`Severity: ok|concern|serious`; at or above `continueSeverity` (`concern` by default, `serious`, or `never` to only
show it) the agent is sent back to work with the advice, once per turn. A failed, slow (25 s) or unlabeled review
lets the turn end. `/advisor off` pauses it for the session. `collapsedLines` (default 0 = all) limits how many lines of
advice the card shows.

## Limits worth knowing

- The model tool runs under the host's tool deadline (60 s by default); a slow advisor model ends the call.
- `/advisor ask` hands the question to the advisor role as a package-attributed request; the transcript
  shows it as a quiet "Asked advisor" line, not as something you typed.
- The recent-conversation summary comes from the request hooks, so it covers what the main agent has been
  sent since the package started; a freshly installed package has no history until the next request.
- A held call is a refusal the model sees as a policy denial; the instruction that explains it arrives with
  the next request. If `advisor.consult` is not selected for the model, auto mode cannot be satisfied.

Build: `pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false && pnpm run build &&
pnpm run pack` in this directory. Tests: `plugins/advisor/test/*.test.ts` (unit tests plus a real runtime
run with a scripted main agent and a scripted advisor model; they need the packed `.tgz`).
