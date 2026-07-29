# sypi-budget

Preflight token budgeting and prompt-cache accounting. `/budget` is the only surface; **no model-facing tool** — a tool schema here would spend prefix tokens on every request forever to expose accounting the model never calls. This is machinery for the human and for the loop.

## Why budgeting at injection time, never by eviction

Prompt caching keys on an **exact prefix match**. Evicting or reordering injected content changes the prefix bytes, so every subsequent turn is a cache miss: at Anthropic's published multipliers a rewritten token costs `1.25×` the base input rate against the `0.1×` it would have cost to read, so trimming the prefix to save `N` tokens can cost more than `10×N` of savings back on the very next request. Budgeting therefore happens once, at session start, and what does not fit is never injected.

## Two budgets, deliberately different shapes

**Prefix budget** (`budget.ts` → `planPrefix`) is spent once. Sources declare a cost and a value, get ranked by **value per worst-case token**, and fill the budget greedily — skipping (not stopping at) a source that does not fit, so one large low-density source cannot block every smaller one behind it. Every source gets a logged decision with a reason, admitted or not. Ranking is deterministic: density, then declared value, then id.

**Conversation budget** (`ConversationLedger`) is **cumulative over the live window, not a per-turn append cap**. A per-turn cap bounds the growth _rate_; it does not bound the spend, because every prior tool result and memory block is re-sent in full on every later request until compaction releases it. The ledger tracks what is _resident_, so a 500-token append is refused once the window is full even though the same append passes any per-turn cap — the suite asserts exactly that divergence. Compaction is the release valve (`release(ids)`), and `ranked()` names what to release first.

## Exceeding the budget is impossible, not discouraged

Admission spends `worstCase`, never the point estimate: `worstCaseTokens(estimate, family) = ceil(estimate × (1 + bound))`. The cap therefore holds at the estimator's _stated error bound_ rather than at its average accuracy. `planPrefix` cannot return `spent > budget`; the one escape is required sources whose floor already exceeds the configured budget, which is reported as `overflow` and surfaced as a configuration error rather than a silent overrun.

Scope honesty: the planner is authoritative for anything assembled through it. At runtime the host has already registered its tools by the time the `context` hook can see them and exposes no unregister seam, so the session-start plan reports what it _would not_ have admitted rather than removing it. That advisory half shrinks as prefix assembly moves behind this planner.

## Preflight counting, with a bound

Provider-reported usage arrives with the response, so it can reconcile but can never gate an injection-time decision. `tokenizer.ts` is a local per-model estimator: it walks the text once, classifying maximal runs (identifier, digits, punctuation, indentation, CJK, other non-ASCII) and charging each a per-family rate that models what BPE actually does — common subwords merge hard, random-looking runs (hex, base64, uuid) barely merge, indentation collapses into a couple of whitespace tokens, and non-Latin scripts cost by UTF-8 byte.

**The bound is the deliverable.** `fixtures.ts` holds 46 recorded samples across prose, markdown, TypeScript, JSON tool schemas, shell, diffs, paths, logs, identifiers, numbers, hex/base64 blobs, CJK, Korean, accented Latin, emoji, YAML, SQL, and HTML. 24 are `role: "fit"` (they set the rates); 22 are `role: "holdout"` and were never used for fitting — the published bound is measured there. Never move a sample between roles to make a number look better; that silently converts a measured bound into a fitted one.

Measured on the holdout half, against the recorded tokenizations:

| family | worst per-sample |   p95 | mean | aggregate | chars/4 worst | chars/4 aggregate |
| ------ | ---------------: | ----: | ---: | --------: | ------------: | ----------------: |
| claude |            32.5% | 21.0% | 7.3% |     +0.6% |         78.3% |            −24.1% |
| o200k  |            23.8% | 19.1% | 8.4% |     +1.5% |         95.8% |            −19.3% |
| cl100k |            28.8% | 24.5% | 8.5% |     −1.9% |         88.0% |            −21.5% |

`TOKEN_ERROR_BOUND` publishes the per-source bound (claude/cl100k `0.35`, o200k `0.30`), rounded up from the worse of the two corpora — the fit half is where cl100k (33.3%) and o200k (27.8%) peak, the holdout half is where claude does. `PREFIX_AGGREGATE_BOUND` is `0.05`: per-run errors are uncorrelated and cancel heavily once tens of thousands of tokens are summed, which is the regime a prefix estimate actually operates in. The tightest aggregate observed anywhere is 4.77% (o200k, fit half).

Reproduce this table with `npx tsx` over `fixtures.ts` and `estimateTokens`; the suite asserts the bounds it implies on every run.

Reference tokenizers: `o200k_base`/`cl100k_base` are **exact** for the OpenAI-family models that use them. `@anthropic-ai/tokenizer` is Anthropic's _published legacy_ Claude tokenizer — no tokenizer is published for current Claude models, so it is the closest public reference and a stated proxy, not ground truth. That is precisely why the drift monitor exists.

Regenerate and re-measure without adding a repository dependency:

```
npx --yes --package=gpt-tokenizer --package=@anthropic-ai/tokenizer \
  node tooling/tokenizer-calibration/calibrate.mjs
npx vitest run extensions/sypi-budget
```

## Reconciliation and drift

`drift.ts` compares each turn's preflight estimate against the provider's reported input total (uncached + cache-read + cache-write, since the estimate covers all of them). It reports two things: `ratio`, a systematic-bias correction that drives mean error to zero, and `observedBound`, the worst relative error seen. When `observedBound` outgrows the published bound the surface says so — the bound was wrong for this workload, and admission control has been under-budgeting. For a one-off exact measurement outside the request path, a provider's token-counting endpoint is the right ground truth; it is a network round trip and so cannot be the per-source enforcement path.

## The prefix is not sealed

`invalidation.ts` enumerates every event that rewrites it, with a cost model rather than a guess. Providers assemble the cached prefix as **tools → system → messages**, so a change to one segment invalidates that segment _and every segment after it_: a tool-list change costs the whole prefix, a message change costs only the conversation. `rewriteTokens` derives the cost from live segment sizes; `rewritePremiumUsd` charges the `write − read` gap, because the read price would have been paid either way.

Thirteen events, of which the product announces exactly one today:

| event                          | segment  | timing             | announced |
| ------------------------------ | -------- | ------------------ | --------- |
| mcp server added               | tools    | immediate          | no        |
| mcp server reconnected         | tools    | immediate          | no        |
| tool registered mid-session    | tools    | immediate          | no        |
| reload                         | tools    | immediate          | no        |
| profile change                 | tools    | immediate          | no        |
| model change                   | tools    | immediate          | no        |
| mcp server removed             | —        | deferred to reload | no        |
| context file changed           | system   | deferred to reload | no        |
| volatile content in the prefix | system   | recurring          | no        |
| compaction                     | messages | immediate          | **yes**   |
| cache breakpoint out of range  | messages | immediate          | no        |
| cache expired                  | tools    | recurring          | no        |
| prefix below the cache minimum | —        | never cached       | no        |

Two rows are the ones a naive design gets wrong. **Removing an MCP server costs nothing now and does not shrink the prefix** — the host exposes no unregister seam, so the tools stay live until a reload, and removing a server to save tokens saves nothing this session. **A reconnect with an identical tool set still rewrites**, because `listTools()` need not return byte-identical order; canonicalizing the serialization is the fix.

The framing correction the design needed: there is no general MCP lazy-schema-loading system. What exists is mid-session registration through the host's tool API, and connect/reconnect actions on the `/mcp` board that register schemas into an already-cached prefix. `classifyChange` names the event from a fingerprint diff, in the provider's own precedence order — model, then tools, then system.

## Configuration

Profile key `budget`, read defensively (core's `Profile` does not declare it), any malformed field falling back to the default: `prefixTokens` (32000), `conversationTokens` (120000), `reserveOutputTokens` (8000), `announce` (true), `values` (per-source ranking overrides keyed by source id, e.g. `"mcp:atlassian": 95`).

## Laws

**L9** — one command, zero tools. **L10** — imports `sypi-core` and host types only; the pure modules (`tokenizer`, `budget`, `invalidation`, `sources`, `drift`) import nothing. **L11** — nothing written outside the session; the plan, ledger, drift samples, and invalidation log are all in memory. **L15** — `/budget` opens a centered board through `mountBoard`. **L20** — the suite is hermetic: fixed inputs with recorded expected counts, no wall clock, no network, no real user state. `registerBudget(pi, deps)` injects the config reader so the wiring is driven without a host.

## Relationship to neighbours

`sypi-context`'s `/tokens` reports what context _is_ — composition, spend, per-server audit, savings. This domain is the enforcement half: what may be injected, what the window may hold, and what a rewrite costs. `sypi-cacheaudit` detects the `prefix-volatility` row above; this domain prices it. None of the three import each other.
