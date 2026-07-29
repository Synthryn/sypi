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

## Counting: provider first, tokenizer next, estimate last

The count itself is **not this domain's** — it lives in `core/tokens.ts`, because five separate `chars/4` estimators disagreeing about the same bytes is worse than any one of them being wrong. `countTokens` resolves three tiers in order and always reports which one answered:

| tier        | when                                  | bound                        |
| ----------- | ------------------------------------- | ---------------------------- |
| `provider`  | a provider-reported count exists      | none — exact                 |
| `tokenizer` | the model maps to a calibrated family | that family's measurement    |
| `estimate`  | the model matches nothing             | `UNKNOWN_MODEL_BOUND` (0.50) |

The third tier is the honest one: a model nobody has calibrated is counted under the most conservative family as a **proxy**, with a bound wide enough to say so, and `describeCount` puts "model not calibrated" on the board rather than letting an uncalibrated number pass for a measured one. `budget.families` pins a family per model-id substring, which promotes a model out of that tier without waiting for a release.

Provider counts never gate an injection — they arrive with the response — but they do feed back: `drift.correction()` is applied to the next request's estimate, so a systematic bias measured on real traffic is corrected rather than merely reported.

`core/tokens.ts` is a local per-model estimator: it walks the text once, classifying maximal runs (identifier, digits, punctuation, indentation, CJK, other non-ASCII) and charging each a per-family rate that models what BPE actually does — common subwords merge hard, random-looking runs (hex, base64, uuid) barely merge, indentation collapses into a couple of whitespace tokens, and non-Latin scripts cost by UTF-8 byte.

**The bound is the deliverable.** `fixtures.ts` holds 46 recorded samples across prose, markdown, TypeScript, JSON tool schemas, shell, diffs, paths, logs, identifiers, numbers, hex/base64 blobs, CJK, Korean, accented Latin, emoji, YAML, SQL, and HTML. 24 are `role: "fit"` (they set the rates); 22 are `role: "holdout"` and were never used for fitting — the published bound is measured there. Never move a sample between roles to make a number look better; that silently converts a measured bound into a fitted one.

Measured on the holdout half, against the recorded tokenizations:

| family | worst per-sample |   p95 | mean | aggregate | chars/4 worst | chars/4 aggregate |
| ------ | ---------------: | ----: | ---: | --------: | ------------: | ----------------: |
| claude |            32.5% | 21.0% | 7.3% |     +0.6% |         78.3% |            −24.1% |
| o200k  |            23.8% | 19.1% | 8.4% |     +1.5% |         95.8% |            −19.3% |
| cl100k |            28.8% | 24.5% | 8.5% |     −1.9% |         88.0% |            −21.5% |

`TOKEN_ERROR_BOUND` publishes the per-source bound (claude/cl100k `0.35`, o200k `0.30`), rounded up from the worse of the two corpora — the fit half is where cl100k (33.3%) and o200k (27.8%) peak, the holdout half is where claude does. `PREFIX_AGGREGATE_BOUND` is `0.05`: per-run errors are uncorrelated and cancel heavily once tens of thousands of tokens are summed, which is the regime a prefix estimate actually operates in. The tightest aggregate observed anywhere is 4.77% (o200k, fit half).

Reproduce this table with `npx tsx` over `fixtures.ts` and `estimateTokens`; the suite asserts the bounds it implies on every run. The rates and the fixtures moved to core untouched — the bound is a measurement, and re-deriving it casually would throw away the only number here that was not asserted into existence.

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

## Attribution that reconciles

`sources.ts` prices each tool **individually** inside its group, so "host tools cost 9k" can be followed to "this one parameter schema costs 2.1k of it". `attribution.ts` then does the part that makes the breakdown worth reading: the prefix is counted a second time as one joined string, and `reconcile` reports the gap between that measurement and the sum of everything attributed. Inside `PREFIX_AGGREGATE_BOUND` the breakdown is complete and the gap is estimator noise; outside it, something is being injected that no source declared, and the report says so rather than absorbing it into a rounding error.

`largestReducible` ranks on what a user can actually drop. Ranking on raw size would name the system prompt in every session, which is both the largest row and the one nobody can remove.

## Breakpoints, and the headroom that is not there

`breakpoints.ts` models where the provider's cache markers really land, because a budget boundary that does not coincide with one saves nothing.

The design this repository started from assumed four breakpoints with three spare. Measured against the request builder, that is wrong in the direction that matters: under **subscription OAuth the system array is two separately marked blocks** — the provider's required first-party identity block and our own prompt — so the OAuth path spends **four of four** and has none left. The plain-key path spends three and has one spare. A new boundary on the subscription path has to displace an existing marker, not add one.

Three ways the count falls further, each handled explicitly: a provider that rejects `cache_control` on tool definitions leaves the tool schemas unsealed (`toolsCacheable`), a request with no tools never places that marker, and disabled retention places none at all. The last is the documented **uncached path** — nothing is invalidated because nothing cached, every turn pays full input price, and the report names it rather than reporting a degraded cache. It is observed rather than assumed: a turn that reports neither a read nor a write flips `caching` off for the rest of the session.

## Cache state: hit, partial, miss, stale, reset

Read and write tokens alone cannot tell a rewrite from an expiry — both read nothing and write everything. What separates them is whether the prefix changed, which this domain already knows from its own fingerprint diff, so `classifyCache` takes the usage numbers **and** the observed cause:

| state      | condition                           | remedy                                  |
| ---------- | ----------------------------------- | --------------------------------------- |
| `hit`      | read, no write                      | none — this is what should happen       |
| `partial`  | read and write                      | none — the steady state writes its tail |
| `miss`     | write, no prior entry               | none — a session has to write once      |
| `stale`    | write, no read, **nothing changed** | the retention trade-off                 |
| `reset`    | write, no read, **a named cause**   | that event's own mitigation             |
| `uncached` | neither                             | the below-minimum note                  |

`stale` is the row a naive design gets wrong: blaming the user for a rewrite they did not cause. Every state a user can act on carries a remedy, and the suite asserts it. `announceCache` defaults to `changes`, so an ordinary hit says nothing.

## Configuration

Profile key `budget`, read defensively against a local schema, any malformed field falling back to the default. Every threshold this domain has is here; none of them is a constant in code.

| field                 | default     | what it decides                                           |
| --------------------- | ----------- | --------------------------------------------------------- |
| `prefixTokens`        | `32000`     | worst-case tokens the sealed prefix may spend             |
| `conversationTokens`  | `120000`    | cumulative worst-case tokens the live window may hold     |
| `reserveOutputTokens` | `8000`      | tokens held back for the reply                            |
| `announce`            | `true`      | surface a receipt when the prefix is rewritten            |
| `announceCache`       | `"changes"` | cache states that interrupt: `never`, `changes`, `always` |
| `values`              | `{}`        | per-source ranking overrides, e.g. `"mcp:atlassian": 95`  |
| `families`            | `{}`        | tokenizer family per model-id substring                   |
| `cacheBreakpoints`    | `4`         | markers the provider allows per request                   |
| `compactAtPressure`   | `0.9`       | window fill at which the release valve opens              |
| `autoCompact`         | `true`      | open the valve, or only name the remedy                   |

## The report

`/budget` opens a centered board built on the shared list surface, so the cursor, the wheel, click-to-open and the generated legend all come from one binding table — neither device is the other's fallback. Rows expand on focus: **prefix** (attribution, reconciliation, the largest reducible source, and every source not injected with its reason), **conversation window** (resident tokens, headroom, what compaction would have to free), **cache** (breakpoint placement, per-segment alignment, recent states and rewrites), **estimator** (which tier answered and how far drift has moved), then one row per prefix source with its parts largest-first.

The board and the headless fallback render the same `reportRows`, so a session with no terminal cannot drift from one with a terminal. Before the first request the prefix row says it is not sealed yet and why, rather than showing an empty frame.

## Laws

**L9** — one command, zero tools. **L10** — imports `sypi-core` and host types only; the pure modules (`budget`, `invalidation`, `sources`, `drift`, `attribution`, `breakpoints`, `cachestate`) import nothing beyond core's counter. **L11** — nothing written outside the session; the plan, ledger, drift samples, cache history and invalidation log are all in memory. **L15** — `/budget` opens a centered board through `mountBoard`. **L16** — one binding table serves keyboard and pointer, the legend is generated from it, and the first-run state names what has not happened yet. **L20** — the suite is hermetic: fixed inputs with recorded expected counts, no wall clock, no network, no real user state. `registerBudget(pi, deps)` injects the config reader so the wiring is driven without a host.

## Relationship to neighbours

`sypi-context`'s `/tokens` reports what context _is_ — composition, spend, per-server audit, savings. This domain is the enforcement half: what may be injected, what the window may hold, and what a rewrite costs. `sypi-cacheaudit` detects the `prefix-volatility` row above; this domain prices it. None of the three import each other.
