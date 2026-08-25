# Token-overhead benchmark

Measures what every single request to the model costs this product in prompt
tokens, and how much of that is SyPi-specific wrapper overhead versus the
upstream pi baseline.

## What it measures

1. **System prompt against the prefix budget.** The assembled system message
   plus the provider tools block is the stable prefix of every request. The
   harness rebuilds that exact payload with the product's own builders and
   resource loader (bundled extensions, skills, AGENTS.md context files,
   profile switches) and counts it with the product's tokenizer estimate
   (cl100k proxy; the deepseek family is uncalibrated there). The package-owned
   policy (rules + style blocks) is compared against
   `SESSION_PROMPT_PREFIX_TOKEN_BUDGET`.
2. **SyPi token overhead versus bare pi on the same task.** The upstream pi
   checkout's own `buildSystemPrompt` is loaded and called with the identical
   inputs; the delta is decomposed per component (rules, style blocks,
   extension tool schemas, context, skills) so the "why" is visible.
3. **Live ground truth (optional, `--live`).** The exact assembled payload is
   sent to `api.deepseek.com` (deepseek-v4-flash only) twice per snapshot —
   cold and warm — and the real `usage.prompt_tokens` / `cached_tokens`
   numbers are read back, converting the local tokenizer estimate into a
   calibration ratio and showing the warm-cache hit fraction and its steady
   state per-request cost.

## Usage

```sh
# Local only, zero spend:
npx tsx packages/coding-agent/test/bench/token-overhead/run.ts

# With live validation against api.deepseek.com (spends money, hard ceiling):
npx tsx packages/coding-agent/test/bench/token-overhead/run.ts --live --budget 10
```

Options: `--live`, `--budget <usd>` (default 10), `--cwd <path>`, `--model <id>`
(default deepseek-v4-flash), `--task "<text>"`, `--out <dir>`,
`--pi-dir <path>` (default `<repo>/../sypi-refs/pi`, override with
`SYPI_REFS_DIR`).

Reports land in `results/<iso-timestamp>/report.md` plus `metrics.json`.

The API key is resolved from `DEEPSEEK_API_KEY` or `deepseek.key` in
`~/.local/share/opencode/auth.json`; it is never printed or persisted.

Spend discipline: every live call's cost is computed from the API's own usage
numbers at the catalog flash rate card (input 0.14, output 0.28, cache read
0.0028 USD per 1M tokens). The run stops as soon as the cumulative spend
exceeds the ceiling, even mid-pair.

## Interpretation

- The prefix is paid on **every** request, so shrinking it pays on every
  request. The tools block and context files dominate it; the package-owned
  rules/style policy is deliberately capped by a budget constant.
- DeepSeek's automatic prefix caching prices a cache hit at 2% of the input
  rate. A stable system message + tools block means turn 2+ of a session pays
  nearly nothing for the prefix; the cold-start request and any request whose
  prefix changes (tools swapped, context appended) pays full input price.
- The pi baseline numbers use the upstream checkout's own prompt builder
  including its always-on documentation block; SyPi removed that block and
  adds rules, style blocks, and extension tool schemas instead. The delta is
  decomposed in the report.
- Calibration: the live run measured the real deepseek tokenizer at roughly
  4-6% above the product's cl100k proxy estimate (sypi payload 10329 real vs
  9739 local; pi 6706 vs 6411). Report both numbers.

## Findings from the live run (2026-08-06)

- **DeepSeek rejects the builtin `edit` tool schema.** The product serializes
  the TypeBox union schema as `{"anyOf": [...]}` with no top-level `type`.
  DeepSeek's validator demands `type: "object"` and answers 400 (`Invalid
schema for function`); adding `"type": "object"` to the same schema passes.
  A live session on api.deepseek.com with the edit tool active fails its first
  request. Live token numbers in the report are therefore measured with the
  `edit` tool dropped (its local-estimate contribution is 412 tokens).
- **The server-side prefix cache persists across runs** (and, by extension,
  across requests from different processes): a later benchmark run measured
  round-1 cache hits against bytes cached by an earlier run minutes before.
  Round 1 is cache-busted in the harness so the cold price is always real.

## Caveats

- Token counts use the product's cl100k estimate; the live run calibrates it
  against the real deepseek tokenizer. Expect the proxy to be off by tens of
  percent; the report lists both numbers.
- The `agent` and `ask_user` host tools are included with stubbed adapters
  (adapter-dependent catalog text and overlay strings are absent).
- The pi baseline embeds its own package documentation paths; token counts
  for that block vary slightly with installation path length.
- The benchmark is intentionally hermetic for the gates: it is never picked
  up by `npm run check` (no `*.test.ts` suffix, lives under `packages/`), it
  makes no network calls without `--live`, and it writes only to its own
  `results/` directory.
