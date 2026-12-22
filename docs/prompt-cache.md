# Prompt cache and request layout

Providers cache the start of a request. SyPi keeps that start the same from turn to turn so the cache is hit.

## What stays fixed

Within a session, the system prompt and the tool list are byte-identical from one request to the next, unless the person changes the profile, a rule file, a directory or the tools themselves. The system prompt holds only the built-in base, address kinds, profile instructions, rule files and directories.

## What moves to the end

Facts that change between requests are sent as a final context message after the history, marked as context and not as a user message:

- the environment line (working directory, platform, branch, date)
- the workspace file tree
- notes from MCP servers
- the skills selected for this turn

The message joins the last user turn where the provider needs roles to alternate. Plugins that transform request instructions are offered the system prompt and this context as two parts; if a plugin merges them, everything goes in the system prompt for that request.

## Compaction

A summary request keeps the session's system prompt and tool list and replaces only the history with the summary prompt, so it starts with the same cached prefix. If the request would not fit with the tools, they are left out. The summary prompt tells the model to call no tools.

## History from another model

Provider-specific items (reasoning, signatures, call ids) are sent only to the model, provider and account that produced them. Under any other binding the turn is replayed from its text, and a tool result from the earlier binding is sent as plain user text.

`tests/unit/runtime/context/prompt-prefix.test.ts` fails if the system prompt differs between two turns that differ only in the user message and the changing facts.
