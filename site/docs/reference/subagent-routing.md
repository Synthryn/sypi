# Subagent Routing (Degradation-Aware Chains)

Each subagent role resolves to a provider/model by walking an ordered
fallback chain top to bottom, skipping any provider that is unavailable or
exhausted (quota or rate-limit). DeepSeek (via OpenRouter) is metered and
always available — the floor under every chain. The work profile still
always defaults to `deepseek-v4-flash`.

Kimi's thinking toggle is independent of `@effort` — a `kimi-k3` entry
carries an explicit `# thinking on` / `# thinking off` comment, since the
same model appears with thinking on in some chains (reviewer, planner) and
off in others (general, orchestrator) regardless of whether an `@effort`
suffix is present.

For the role roster these chains back, see
[Subagents & Roster](../concepts/subagents-and-roster.md).

## Global degradation rules

1. **protect-claude:** Claude Pro quota is tiny (about 1/20 of the old Max
   20x plan). Non-deep roles rank Claude second-to-last — it must survive
   for reviewer/debug-oracle even when other subs die.
2. **cross-vendor-review:** reviewer must resolve to a DIFFERENT provider
   than execution resolved to this session. If same, skip to the next entry
   in the chain.
3. **effort-decay:** when a role lands on a provider lower in its chain,
   drop one effort level (max→xhigh→high→medium→low floor). Fallback
   providers are usually absorbing overflow — don't compound quota drain.
4. **deep-collapse:** if NO reasoning-tier provider is up (kimi k3, claude,
   codex sol), deep roles route to `deepseek-v4-pro@xhigh` metered rather
   than a weak sub model. Pay pennies, keep quality.
5. **single-sub mode:** if exactly one sub remains, ALL utility roles
   (quick/search/git-glue/docs) drop to that sub's cheapest model at lowest
   effort; deep roles split between the sub's best model and
   `deepseek-v4-pro` metered.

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
      - xai/grok-4.5@high
      - minimax/minimax-m3
      - openai-codex/gpt-5.6-terra@medium
      - moonshot/kimi-for-coding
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
      - xai/grok-4.5@high # live web data bonus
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

## Worked examples

Chains resolve these automatically at runtime; these traces show why.

**Only Claude + MiniMax left (Codex/Kimi/Grok windows dead):**

- deep roles → opus@max/sonnet@medium until Pro quota gone, then m3, then
  deepseek-pro metered
- execution/bulk/utility → all m3 (Claude skipped per rule 1) — MiniMax 5h
  window under heavy load → DeepSeek Flash pennies
- reviewer → sonnet (differs from m3 execution)

**Only Codex + Claude left:**

- deep → sol@high primary (rule 3 already decayed from k3), debug-oracle →
  opus@max
- execution/general/utility → terra@medium/luna@low
- reviewer → sonnet (differs from Codex execution)
- bulk → luna@medium — burn overflow credits before touching Claude

**Only Kimi left (single-sub mode, rule 5):**

- deep → k3 + deepseek-pro@xhigh split
- everything else → kimi-for-coding, utility at thinking-off
- reviewer → deepseek-pro@high (cross-vendor vs k3)

**Everything dead:** the whole board runs DeepSeek Flash/Pro metered — worst
case roughly $0.10-0.90/task, survivable for days on the $20 buffer.
