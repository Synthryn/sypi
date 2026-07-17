# Subagent routing v4 — degradation-aware chains (reference)

Status: **implemented 2026-07-17** (T-181 exhaustion cooldown · T-182 effort-decay · T-183
chains · T-184 Kimi OAuth · T-185 routing catalog · T-187 MiniMax OAuth). The yaml below is
the design as researched (2026-07-16); the shipped chains live in
`extensions/jardopi-subagents/agents/*.md` with these id mappings:

- `moonshot/kimi-k3` → `kimi-coding/k3` · `kimi-k3-1m` → `kimi-coding/k3` (no 1M variant in
  the kimi-coding catalog) · `kimi-for-coding` → `kimi-coding/kimi-for-coding`
- `minimax/minimax-m3` → `minimax/MiniMax-M3`
- `deepseek/*` → `openrouter/deepseek/deepseek-v4-flash` / `-pro` (slugs verified live)
- kimi "thinking on/off" is expressed by the existing `@effort` suffix: effort present →
  `thinking: enabled` at the mapped level, omitted → `thinking: disabled` (no new syntax).

Rules 4–5 (deep-collapse / single-sub) are implicit in the chains, deliberately not coded.

Rule: router walks chain top→down, skips unavailable/exhausted providers.
`deepseek/*` is metered (always available) — the floor under every chain.
Work profile still always defaults to `deepseek-v4-flash`.

## Global degradation rules

1. **protect-claude:** Claude Pro quota is tiny (1/20 of the old Max 20x). Non-deep roles rank
   Claude second-to-last — it must survive for reviewer/debug-oracle even when other subs die.
2. **cross-vendor-review:** reviewer must resolve to a DIFFERENT provider than execution
   resolved to this session. If same, skip to next in chain.
   _(Already implemented: `enforceReviewerRule` in `roster.ts`.)_
3. **effort-decay:** when a role lands on a provider lower in its chain, drop one effort level
   (max→xhigh→high→medium→low floor). Fallback providers are usually absorbing overflow —
   don't compound quota drain.
4. **deep-collapse:** if NO reasoning-tier provider is up (kimi k3, claude, codex sol), deep
   roles route to `deepseek-v4-pro@xhigh` metered rather than a weak sub model. Pay pennies,
   keep quality.
5. **single-sub mode:** if exactly one sub remains, ALL utility roles (quick/search/git-glue/
   docs) drop to that sub's cheapest model at lowest effort; deep roles split between the
   sub's best model and `deepseek-v4-pro` metered.

## Role chains

```yaml
roles:
  general:
    chain:
      - openai-codex/gpt-5.6-terra@medium
      - minimax/minimax-m3
      - moonshot/kimi-k3 # thinking off
      - xai/grok-4.5@high
      - anthropic/claude-sonnet-5@medium
      - deepseek/deepseek-v4-flash@high

  orchestrator:
    chain:
      - openai-codex/gpt-5.6-terra@medium
      - moonshot/kimi-k3 # thinking off
      - minimax/minimax-m3
      - xai/grok-4.5@low
      - anthropic/claude-sonnet-5@medium
      - deepseek/deepseek-v4-flash@high

  reviewer: # rule 2: must differ from execution's provider
    chain:
      - anthropic/claude-sonnet-5@medium
      - openai-codex/gpt-5.6-sol@high
      - moonshot/kimi-k3 # thinking on
      - xai/grok-4.5@high
      - minimax/minimax-m3
      - deepseek/deepseek-v4-pro@high

  planner:
    chain:
      - moonshot/kimi-k3 # thinking on
      - openai-codex/gpt-5.6-sol@high
      - anthropic/claude-sonnet-5@medium
      - xai/grok-4.5@high
      - minimax/minimax-m3
      - deepseek/deepseek-v4-pro@xhigh

  deep-backend:
    chain:
      - moonshot/kimi-k3 # thinking on
      - anthropic/claude-opus-4-8@max # ration — Pro quota
      - openai-codex/gpt-5.6-sol@high
      - xai/grok-4.5@high
      - minimax/minimax-m3
      - deepseek/deepseek-v4-pro@xhigh

  deep-frontend:
    chain:
      - moonshot/kimi-k3 # thinking on
      - openai-codex/gpt-5.6-terra@high
      - anthropic/claude-sonnet-5@medium
      - xai/grok-4.5@high
      - minimax/minimax-m3
      - deepseek/deepseek-v4-flash@xhigh

  debug-oracle:
    chain:
      - anthropic/claude-opus-4-8@max
      - moonshot/kimi-k3-1m # thinking on, 1M ctx
      - openai-codex/gpt-5.6-sol@xhigh
      - xai/grok-4.5@high
      - minimax/minimax-m3
      - deepseek/deepseek-v4-pro@xhigh

  execution:
    chain:
      - xai/grok-4.5@high # probe month
      - minimax/minimax-m3
      - openai-codex/gpt-5.6-terra@medium
      - moonshot/kimi-for-coding # K2.7
      - anthropic/claude-sonnet-5@medium
      - deepseek/deepseek-v4-flash@high

  repo-analyst:
    chain:
      - moonshot/kimi-k3-1m # 1M ctx
      - minimax/minimax-m3 # 1M ctx
      - openai-codex/gpt-5.6-terra@high
      - xai/grok-4.5@high
      - anthropic/claude-sonnet-5@medium
      - deepseek/deepseek-v4-flash@xhigh # 1M ctx

  quick:
    chain:
      - openai-codex/gpt-5.6-luna@low
      - minimax/minimax-m3
      - moonshot/kimi-for-coding
      - xai/grok-4.5@low
      - anthropic/claude-haiku-4-5
      - deepseek/deepseek-v4-flash@high

  codebase-search:
    chain:
      - openai-codex/gpt-5.6-luna@low
      - moonshot/kimi-for-coding
      - minimax/minimax-m3
      - xai/grok-4.5@low
      - anthropic/claude-haiku-4-5
      - deepseek/deepseek-v4-flash@high

  git-glue:
    chain:
      - openai-codex/gpt-5.6-luna@low
      - moonshot/kimi-for-coding
      - minimax/minimax-m3
      - xai/grok-4.5@low
      - anthropic/claude-haiku-4-5
      - deepseek/deepseek-v4-flash@high

  docs-research:
    chain:
      - openai-codex/gpt-5.6-luna@low
      - moonshot/kimi-k3 # thinking off
      - xai/grok-4.5@high # live X/web data bonus
      - minimax/minimax-m3
      - anthropic/claude-haiku-4-5
      - deepseek/deepseek-v4-flash@high

  bulk:
    chain:
      - xai/grok-4.5@low
      - minimax/minimax-m3
      - openai-codex/gpt-5.6-luna@medium
      - moonshot/kimi-for-coding
      - deepseek/deepseek-v4-flash@high # claude never — quota waste on boilerplate
```

## Worked examples (chains resolve these automatically)

**Only Claude + MiniMax left (Codex/Kimi/Grok windows dead):**

- deep roles → opus@max/sonnet@medium until Pro quota gone, then m3, then deepseek-pro metered
- execution/bulk/utility → all m3 (Claude skipped per rule 1) — MiniMax 5h window under heavy
  load → DeepSeek Flash pennies
- reviewer → sonnet (differs from m3 execution ✓)

**Only Codex + Claude left:**

- deep → sol@high primary (rule 3 already decayed from k3), debug-oracle → opus@max
- execution/general/utility → terra@medium/luna@low
- reviewer → sonnet (differs from Codex execution ✓)
- bulk → luna@medium — burn overflow credits before touching Claude

**Only Kimi left (single-sub mode, rule 5):**

- deep → k3 + deepseek-pro@xhigh split
- everything else → kimi-for-coding, utility at thinking-off
- reviewer → deepseek-pro@high (cross-vendor vs k3 ✓)

**Everything dead:** whole board runs DeepSeek Flash/Pro metered — worst case ~$0.10–0.90/task,
survivable for days on the $20 buffer.

## Gap analysis vs current implementation

Already have:

- Ordered chain walk (`walkFallback`) skipping non-authed providers + engine-unavailable
  quirks; `@effort` suffix parsing (`parseFallbackRef`).
- Cross-vendor reviewer rule (`pickReviewer`/`enforceReviewerRule`).
- Model offering gated to authed providers (`gateOfferedModels`).

Missing for v4:

- **Exhaustion detection:** availability today = "is the provider authed". No runtime signal
  for quota/rate-limit exhaustion (429s, sub-window resets). Needs a cooldown registry fed by
  child-run failures so "exhausted" providers are skipped until their window resets.
- **Effort-decay (rule 3):** decay one effort level per chain position fallen.
- **Deep-collapse / single-sub (rules 4–5):** cross-role logic — needs roster-level view of
  which providers are up, not per-role chain walk alone.
- **New providers:** Kimi and MiniMax need subscription OAuth (T-184, T-187). DeepSeek is
  **openrouter'd** — no direct provider; write chain steps as `openrouter/deepseek/...`.

## Provider auth decisions (2026-07-16)

- **Prefer OAuth over raw API keys for subscription providers**, always.
- **Prefer OpenAI-style endpoints over Anthropic-compatible ones.** Known issues with
  Anthropic-compat: Kimi wraps tool results in `role:"user"` (model confusion) and MiniMax
  M2.x streams `reasoning_content` as OpenAI-style deltas, leaking reasoning into output.
- **Kimi (T-184):** Pi's native `kimi-coding` provider is `KIMI_API_KEY`-only. Reference:
  [Leechael/pi-provider-kimi-code](https://github.com/Leechael/pi-provider-kimi-code) — OAuth
  device flow + env-key fallback, OpenAI protocol default (`/coding/v1/chat/completions`).
- **MiniMax (T-187):** [sinamtz/pi-minimax-provider](https://github.com/sinamtz/pi-minimax-provider)
  is API-key-only on the Anthropic endpoint (avoid). Coding Plan OAuth exists — OpenClaw's
  `minimax-global-oauth` / Hermes prove the flow; reverse from there. API docs:
  <https://platform.minimax.io/docs/api-reference/api-overview>
- **DeepSeek:** via openrouter, already authed; no wiring needed.
- **Tickets:** T-181 exhaustion cooldown · T-182 effort-decay · T-183 chains · T-184 Kimi
  OAuth · T-185 routing catalog · T-187 MiniMax OAuth.
