# sypi-subagents

Run independent work in background child sessions with one `agent` tool.
Definitions are Markdown files with validated frontmatter for a focused prompt,
model preference, effort level, fallback list, and enforced tool allow-list.

Definitions can be bundled, user-supplied in SyPi state, or supplied by a
trusted project. More-specific definitions override less-specific definitions.
A malformed definition is skipped with a diagnostic; it never stops a session.

`/agents` opens the child-session board. From it, inspect definitions, launch
work, change a definition, view activity, cancel active work, or read a
completed result. The board works with keyboard and mouse input and has a
useful non-interactive fallback through `agent` operations.

Review definitions require a provider different from the session that produced
the work. Tool allow-lists remain enforced for every child, including a child
started from a project definition.
