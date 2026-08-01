# Subagent execution

`sypi-subagents` runs independent work in background child sessions. Each
definition declares a model preference, effort level, and tool allow-list.
When a preferred model is unavailable, SyPi selects a compatible configured
fallback.

Review definitions require a provider different from the session that produced
the work. A child can only use tools named by its definition, and a malformed
definition is skipped with a diagnostic instead of stopping the session.

Use `/agents` to inspect definitions, start background work, and review running
or completed child output.
