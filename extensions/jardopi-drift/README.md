# jardopi-drift

Drift nudges (T-227): encodes the ask-never-assume house rule as infrastructure without becoming a token-burning nag. Two hook-only mechanisms, zero model-facing tools (L2). **Ask-vs-assume classifier** (`tool_call`): before a consequential op — an edit, or a destructive shell command (`rm -rf`, `git reset --hard`, `drop table`, …) — a gated `cheapQuery` decides whether the agent is about to guess on a genuinely ambiguous point; if so it blocks the op and surfaces the single clarifying question to ask the user. **Detour counter** (`tool_result`): deterministic and zero-LLM — it counts read/search calls since the last edit and, past a threshold, appends a "restate the plan or ask" nudge to that read's own result; a real edit resets it.

The classifier is the token-burning risk, so its anti-nag gating is strict: it is **off by default** (opt-in), never runs headless (no UI means no one to answer — an overnight or subagent run), is suppressed during the night quiet window, and is hard rate-limited so it spawns at most once per window. The detour nudge is on by default (cheap, appended in-context) but is equally night-suppressed and rate-limited. Every knob is profile-tunable under a `drift` key, read defensively (a broken profile keeps the safe defaults):

```jsonc
{
  "drift": {
    "classifier": false, // opt-in: the gated cheapQuery + block
    "detour": true, // the zero-LLM detour nudge
    "detourThreshold": 12, // reads/searches since last edit before nudging
    "night": { "start": 22, "end": 7 }, // quiet window; false disables
    "rateLimitMs": 300000, // min gap between nudges/questions of a kind
    "classifierTimeoutMs": 8000, // ceiling on one classifier query (it blocks)
  },
}
```

L1: imports only `jardopi-core`. L3: no state outside the process (the counter and rate limiter are in-memory, per session). Everything is fail-open — no auth, a spawn failure, a timeout, or off-schema output all let the op proceed; a background gate never blocks real work on its own failure.
