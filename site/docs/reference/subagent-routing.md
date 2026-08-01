# Subagent execution

`sypi-subagents` runs independent work in background child sessions. Each
definition declares an execution preference, effort level, and tool allow-list.
SyPi chooses a compatible configured execution path when needed.

A child can only use tools named by its definition, and a malformed definition
is skipped with a diagnostic instead of stopping the session.

Use `/agents` to inspect definitions, start background work, and review running
or completed child output.
