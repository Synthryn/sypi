# Coming from another tool

What SyPi reads from a Claude Code, Codex, Gemini CLI or OpenCode setup. Reading a file from a
repository never runs anything and never gives the model more permissions.

## Works at once

- `AGENTS.md`. A folder without one has its `CLAUDE.md` read instead.
- Skills in the project's `.agents/skills`: listed by `$`, and the model is told their names.
- Saved prompts in `.claude/commands`, `.codex/prompts`, `.opencode/commands` and `.agents/commands`,
  also in sub-folders, with `$ARGUMENTS` and `$ARGUMENTS[N]` ([prompts](prompts.md)).

## Needs a setting or an import

| What you have                                                                  | Where to turn it on                                                                |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `GEMINI.md`, `.cursorrules`, `.cursor/rules`, `.claude/rules` and other rules  | Profile Context rows, or `u` in `/instructions` ([rule files](rule-files.md))      |
| `CLAUDE.local.md`, `.claude/CLAUDE.md`, `AGENTS.override.md`                   | The same rows                                                                      |
| `.claude/skills`, `.codex/skills`, `.opencode/skills`, your home skill folders | `skills.sources` in Settings ([composer](composer.md))                             |
| `.mcp.json`                                                                    | `mcp.readProjectFile`; each command needs your approval ([MCP](mcp.md))            |
| Instructions, MCP servers and skills in your home folder                       | **Find other tools** copies what you tick ([import](import-settings.md))           |
| Agent files (`.claude/agents`)                                                 | `subagents.rolesDirs`; they only narrow a role's tools ([agents](agent-work.md))   |
| Plugins with `.claude-plugin/plugin.json`                                      | `pluginBundles.directories`, then review and enable ([bundles](plugin-bundles.md)) |

## Not supported

- A subfolder's instruction file read when work first reaches that folder.
- Hooks outside plugin bundles; in bundles only `SessionStart`, `UserPromptSubmit` and `Stop` run.
- Gemini CLI's TOML commands and `.geminiignore`.
- OpenCode's `instructions` globs and web addresses.
- Another tool's automatic memory notes.
