# Subagents

`sypi-subagents` provides background child sessions through one `agent` tool.
Definitions are Markdown files with validated frontmatter and a focused prompt.

Definitions may be bundled with the extension, stored in the user's SyPi state,
or supplied by a trusted project. A user definition overrides a bundled one;
a trusted project definition overrides both. Tool allow-lists are enforced for
each child session.

Use `/agents` to select a definition, launch work, inspect live activity, or
read completed output. See [Subagent execution](../reference/subagent-routing.md)
for fallback and review behavior.
