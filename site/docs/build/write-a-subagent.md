# Write a subagent

A subagent definition is one Markdown file: YAML frontmatter that sets the model, effort, and tools, and a body that is the child's prompt. Put your own definitions in `~/.sypi/subagents/roster/`.

```bash
mkdir -p ~/.sypi/subagents/roster
$EDITOR ~/.sypi/subagents/roster/migration-writer.md
```

A minimal definition:

```markdown
---
name: migration-writer
description: "Write a database migration from a schema change"
tools: read, grep, find, edit, write
effort: medium
model: anthropic/claude-sonnet-5
---

Write one migration file for the schema change the task describes.
Read the existing migrations first and follow their naming and style.
Never edit an applied migration. Report the file you created.
```

Open `/agents`. The new agent is on the list, with `user` as its source. SyPi reads the roster directory each time you open the board.

## The file name and location

| Location                             | What it is                                                       |
| ------------------------------------ | ---------------------------------------------------------------- |
| `~/.sypi/subagents/roster/<name>.md` | Your own definitions, and the seeded copies of the bundled roles |
| `<project>/.sypi/agents/<name>.md`   | A trusted project's definitions                                  |

The file name must match `^[a-z0-9][a-z0-9_-]*\.md$` for SyPi to rewrite it. Any `.md` file in the directory is loaded.

The definition's `name` field decides which agent it is, not the file name. A file with no `name` falls back to the file name without `.md`. A definition whose name matches an existing agent replaces it.

Loading order is bundled roles, then `~/.sypi/subagents/roster/`, then the trusted project directory. Later wins.

## The frontmatter fields

| Field         | Type            | What it does                                                                    |
| ------------- | --------------- | ------------------------------------------------------------------------------- |
| `name`        | string          | The agent's identity. Required in practice — without it, the file name is used. |
| `description` | string          | The one line the roster board shows.                                            |
| `tools`       | list or map     | The child's whole tool surface. See below.                                      |
| `model`       | string          | `provider/model`, with an optional `@effort` suffix.                            |
| `effort`      | string          | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`.                   |
| `fallback`    | list of strings | Models to try, in order, when `model` is not available.                         |
| `spawns`      | list            | Names this agent may delegate to. Written into the child's prompt.              |
| `delegate`    | boolean         | `true` keeps the `agent` tool. Anything else strips it.                         |

Everything below the closing `---` is the child's prompt.

A malformed optional field is dropped, not fatal. A file SyPi cannot parse at all is skipped with a diagnostic.

## Declare the tools

Write a comma-separated list, or a YAML list:

```yaml
tools: read, grep, find, ls, edit, write, bash
```

The list is enforced. SyPi passes it to the child as `--tools`, and the child's prompt states that the list is authoritative. A tool outside it is not callable, even when the extension that owns it is loaded.

These eight names always resolve:

`read`, `grep`, `find`, `ls`, `bash`, `edit`, `write`, `apply_patch`

These names resolve even when their extension is not loaded, so a portable definition can name them:

`web`, `code_intel`, `codegraph`, `ast_edit`, `debug`, `netpeek`, `tasks`, `memory`, `scratch`, `slop`, `atlassian`, `mysql`, `swagger`

An empty or missing `tools` gives the child `read`, `grep`, `find`, `ls`.

`agent` is removed from the list unless the definition sets `delegate: true`. That is what stops a child spawning children by accident.

### Different tools per profile

Give `tools` a map instead. The key is a profile name. `base` is the fallback for every profile that has no key of its own.

```yaml
tools:
  base: read, grep, find, ls, edit, write, bash
  work: read, grep, find, ls, edit, write, bash, mysql, swagger
```

SyPi warns at session start when a key is not a known profile, or when a tool name is not known:

```
roster: migration-writer.md — unknown tool "wrtie" (base)
roster: migration-writer.md — unknown profile "wrok"
```

## Declare the model and the fallback chain

```yaml
model: kimi-coding/k3@xhigh
fallback:
  - anthropic/claude-opus-4-8@max
  - openai-codex/gpt-5.6-sol@high
  - openrouter/deepseek/deepseek-v4-pro@xhigh
```

Each entry is `provider/model`, with an optional `@<effort>` suffix. An OpenRouter model keeps its own inner slash, as in `openrouter/deepseek/deepseek-v4-pro`.

Four bare aliases resolve without a provider: `terra`, `sol`, `luna`, and `fable 5`.

At spawn time SyPi walks `model` then each `fallback` entry, and takes the first whose provider you are signed in to and which is not cooling down after a rate limit. Under the `openrouter-last` routing policy, every OpenRouter entry moves to the end of the chain first.

`@effort` on the chosen step wins over the file's `effort` field.

## Declare delegation

```yaml
delegate: true
spawns: planner, execution, reviewer
```

`delegate: true` keeps the `agent` tool in the child's list, so the child can spawn its own children. `spawns` adds a block to the child's prompt naming the agents it may spawn, with each one's description. `spawns` is instruction, not enforcement — the `agent` tool is what actually gates delegation.

Only the bundled `orchestrator` sets `delegate: true`.

## Write the prompt

The body is the child's system prompt. SyPi adds three things around it:

- The profile's style rules, from the `style` block.
- An authoritative statement of the tool list.
- A handoff instruction telling the child how to end its run.

Write the body as instructions for one job. State what to read first, what to change, what to report. A child gets a fresh context and the task string, and nothing from your session's history.

## Edit a bundled role instead

Do not copy a bundled role's file to a new name to change its model. Press `e` on its row in `/agents`. That writes a per-agent override into the active profile:

```json
{
  "subagents": {
    "reviewer": { "model": "openai-codex/gpt-5.6-sol", "effort": "high" }
  }
}
```

To change a bundled role's prompt or tools, edit its seeded file in `~/.sypi/subagents/roster/`. SyPi records the bytes it seeded in `.seed-hashes.json` in the same directory. Once your file differs from those bytes, SyPi marks it `edited` and never overwrites it, including on an upgrade.

## Ship a subagent with a repository

Put the file at `<project>/.sypi/agents/<name>.md`. SyPi reads that directory only while you trust the project, and a project definition overrides one of yours with the same name.

The tool allowlist is enforced for a project definition exactly as for your own. A project cannot widen a child's tools past what its own `tools` line declares, and it cannot hand a child the `agent` tool without `delegate: true`.

## If your file does not appear in `/agents`

Check the file name. SyPi loads `.md` files only.

Then run `/reload` and look for a parse diagnostic:

```
subagents: skipped malformed agent def ~/.sypi/subagents/roster/migration-writer.md — <reason>
```

A file with a name that collides with a bundled role replaces that role instead of adding a row.

## If `e` does not open an editor for your agent

`e` edits bundled roles only. Change your own definition in its file.

## Next

- [Run work in subagents](../extend/run-work-in-subagents.md) — the roster board, the `agent` tool, and worktree isolation
- [Write a skill](write-a-skill.md) — instructions the agent reads in your own session, with no child process
- [Write an extension](write-an-extension.md) — add a tool a subagent definition can then name
