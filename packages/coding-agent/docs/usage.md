# Using SyPi

This page collects day-to-day usage details that do not fit on the quickstart page.

## Interactive Mode

<p align="center"><img src="images/interactive-mode.png" alt="Interactive Mode" width="600"></p>

The interface has four main areas:

- **Startup header** - shortcuts, loaded context files, prompt templates, skills, and extensions
- **Messages** - user messages, assistant responses, tool calls, tool results, notifications, errors, and extension UI
- **Editor** - input area; border color indicates the current thinking level
- **Footer** - working directory, session name, token/cache usage, cost, context usage, and current model. Totals include assistant responses, usage reported by tools, and summary generation.

The editor can be replaced temporarily by built-in UI such as `/settings` or by custom extension UI.

### Editor Features

| Feature              | How                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------- |
| Context reference    | Type `@` for files, diff, diagnostics, clipboard, latest output, or indexed symbols          |
| Path completion      | Press Tab to complete paths                                                                  |
| Multi-line input     | Shift+Enter, or Ctrl+Enter on Windows Terminal                                               |
| Copy response        | Ctrl+X copies the last assistant message; in `/tree`, it copies the selected message         |
| Images               | Paste with Ctrl+V, Alt+V on Windows, or drag into the terminal                               |
| Skills               | Type `$` to fuzzy-search installed skills                                                    |
| SyPi commands        | Type `/` to fuzzy-search built-in, installed extension, and prompt-template commands         |
| Inherited commands   | Type `>` to fuzzy-search commands imported from supported external agent configurations      |
| Shell command        | Type `!` for recent commands and package scripts; output is sent to the model                |
| Hidden shell command | Type `!!` for the same launcher without sending output to the model                          |
| Settings deep links  | Type `:` to fuzzy-search a settings category or row                                          |
| Contextual help      | Type `?` on empty input                                                                      |
| Quick controls       | Type `=` on empty input                                                                      |
| History search       | Ctrl+R fuzzy-searches sent prompts, or shell history when the draft starts with `!`          |
| External editor      | Ctrl+G opens `externalEditor`, `$VISUAL`, `$EDITOR`, Notepad on Windows, or `nano` elsewhere |

See [Keybindings](keybindings.md) for all shortcuts and customization.

Virtual context references are resolved only when a prompt is sent:

- `@diff` attaches the current Git status and diff.
- `@diagnostics` attaches active startup diagnostics.
- `@clipboard` attaches clipboard text or an image.
- `@last-output` attaches the latest shell or tool result.
- `@symbol:Name` asks CodeGraph for an indexed symbol when CodeGraph is available in the project.

Click model, effort, profile, plan, context, or usage in the footer to open its live control. The
model, effort, plan, and project-trust controls also have immediate actions in `=` quick controls.

## Slash Commands

Type `/` in the editor to search built-in commands, installed SyPi extension commands, and native
prompt templates. Official, optional, and third-party SyPi extensions all use this palette. Type
`>` to search commands inherited from supported external agent configurations; choosing one invokes
its `/name` command. Type `:` to search settings categories and rows; choosing one inserts
`/settings` at that location. Skills are available as `$name`.

| Command                  | Description                                                                |
| ------------------------ | -------------------------------------------------------------------------- |
| `/login`, `/logout`      | Manage OAuth or API-key credentials                                        |
| [`/llama`](llama-cpp.md) | Download, load, and unload llama.cpp router models                         |
| `/model`                 | Switch models                                                              |
| `/settings`              | Thinking level, theme, message delivery, transport                         |
| `/resume`                | Pick from previous sessions                                                |
| `/new`                   | Start a new session                                                        |
| `/name <name>`           | Set session display name                                                   |
| `/session`               | Show session stats and choose import or export                             |
| `/history`               | Browse recent turns; navigate, fork, or restore files                      |
| `/tree`                  | Open history with navigation as the default                                |
| `/trust`                 | Save project trust decision for future sessions                            |
| `/fork`                  | Create a new session from a previous user message                          |
| `/clone`                 | Duplicate the current active branch into a new session                     |
| `/compact [prompt]`      | Manually compact context, optionally with custom instructions              |
| `/reload`                | Reload keybindings, extensions, skills, prompts, themes, and context files |
| `/exit`                  | Exit SyPi (`/quit` is a compatibility alias)                               |

## Message Queue

Messages can be submitted while the agent is still working:

- **Enter** queues a steering message, delivered after the current assistant turn finishes executing its tool calls.
- **Alt+Enter** queues a follow-up message, delivered after the agent finishes all work.
- **Escape** aborts and restores queued messages to the editor.
- **Alt+Up** retrieves queued messages back to the editor.

On Windows Terminal, Alt+Enter is fullscreen by default. Remap it as described in [Terminal setup](terminal-setup.md) if you want sypi to receive the shortcut.

Configure delivery in [Settings](settings.md) with `steeringMode` and `followUpMode`.

## Sessions

Sessions are saved automatically to `~/.sypi/sessions/`, organized by working directory.

```bash
sypi -c                  # Continue most recent session
sypi -r                  # Browse and select a session
sypi --no-session        # Ephemeral mode; do not save
sypi --name "my task"    # Set session display name at startup
sypi --session <path|id> # Use a specific session file or session ID
sypi --fork <path|id>    # Fork a session into a new session file
```

Useful session commands:

- `/session` shows the current session file and ID.
- `/history` shows a flat recent-turn list; use `t` to navigate, `f` to fork, or `r` to restore files.
- `/tree` and `/fork` open that same list with navigation or forking as the default.
- `/clone` duplicates the current active branch into a new session file.
- `/compact` summarizes older messages to free context.

See [Sessions](sessions.md) and [Compaction](compaction.md) for details.

## Context Files

SyPi loads `AGENTS.md` or `CLAUDE.md` at startup from:

- `~/.sypi/AGENTS.md` for global instructions
- parent directories, walking up from the current working directory
- the current directory

Use context files for project conventions, commands, safety rules, and preferences. Disable loading with `--no-context-files` or `-nc`.

### System Prompt Files

Replace the default system prompt with:

- `.sypi/SYSTEM.md` for a project
- `~/.sypi/SYSTEM.md` globally

Append to the default prompt without replacing it with `APPEND_SYSTEM.md` in either location.

### Project Trust

On interactive startup, sypi asks before trusting a project folder that contains project-local settings, resources, or project `.agents/skills` and has no saved decision for the folder or a parent folder in `~/.sypi/trust.json`. Trusting a project allows sypi to load `.sypi/settings.json` and `.sypi` resources, install missing project packages, and execute project extensions.

Before the trust decision, sypi loads only context files, user/global extensions, and CLI `-e` extensions so they can handle the `project_trust` event. Project-local extensions, project package-managed extensions, and project settings are loaded only after the project is trusted. This split also applies when switching to a session from a different cwd whose trust has not been resolved in the current process.

Non-interactive modes (`-p`, `--mode json`, and `--mode rpc`) do not show a trust prompt. Without an applicable saved trust decision, they use `defaultProjectTrust` from global settings: `ask` (default) and `never` ignore those project resources, while `always` trusts them. Pass `--approve`/`-a` or `--no-approve`/`-na` to override project trust for one run.

If no extension or saved decision applies, `defaultProjectTrust` controls the fallback behavior. Set it to `"ask"`, `"always"`, or `"never"` in `~/.sypi/settings.json`, or change it with `/settings`.

`sypi config` and package commands use the same project trust flow, except `sypi update` never prompts. Pass `--approve` to trust project-local settings for one command or `--no-approve` to ignore them.

Use `/trust` in interactive mode to save a project trust decision for future sessions, including trust for the immediate parent folder. It writes `~/.sypi/trust.json` only; the current session is not reloaded, so restart sypi for changes to take effect.

## Exporting Sessions

Use `/session`, choose **export**, then enter an optional destination to write a session to HTML.

## CLI Reference

```bash
sypi [options] [@files...] [messages...]
```

### Package Commands

```bash
sypi install <source> [-l]     # Install package, -l for project-local
sypi remove <source> [-l]      # Remove package
sypi uninstall <source> [-l]   # Alias for remove
sypi update [source|self|sypi]   # Update sypi only, or one package source
sypi update --all              # Update sypi and packages; reconcile pinned git refs
sypi update --extensions       # Update packages only; reconcile pinned git refs
sypi update --models           # Refresh model catalogs only
sypi update --self             # Update sypi only
sypi update --extension <src>  # Update one package
sypi list                      # List installed packages
sypi config                    # Enable/disable package resources
```

These commands manage sypi packages and `sypi update` can update the sypi CLI installation. To uninstall sypi itself, see [Quickstart](quickstart.md#uninstall). `sypi config` and project package commands accept `--approve`/`--no-approve` to trust or ignore project-local settings for one command. `sypi update` never prompts for project trust.

See [SyPi Packages](packages.md) for package sources and security notes.

### Modes

| Flag                  | Description                                               |
| --------------------- | --------------------------------------------------------- |
| default               | Interactive mode                                          |
| `-p`, `--print`       | Print response and exit                                   |
| `--mode json`         | Output all events as JSON lines; see [JSON mode](json.md) |
| `--mode rpc`          | RPC mode over stdin/stdout; see [RPC mode](rpc.md)        |
| `--export <in> [out]` | Export a session to HTML                                  |

In print mode, sypi also reads piped stdin and merges it into the initial prompt:

```bash
cat README.md | sypi -p "Summarize this text"
```

### Model Options

| Option                   | Description                                                            |
| ------------------------ | ---------------------------------------------------------------------- |
| `--provider <name>`      | Provider, such as `anthropic`, `openai`, or `google`                   |
| `--model <pattern>`      | Model pattern or ID; supports `provider/id` and optional `:<thinking>` |
| `--api-key <key>`        | API key, overriding environment variables                              |
| `--thinking <level>`     | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`              |
| `--list-models [search]` | List available models                                                  |

### Session Options

| Option                       | Description                                            |
| ---------------------------- | ------------------------------------------------------ |
| `-c`, `--continue`           | Continue the most recent session                       |
| `-r`, `--resume`             | Browse and select a session                            |
| `--session <path\|id>`       | Use a specific session file or partial UUID            |
| `--fork <path\|id>`          | Fork a session file or partial UUID into a new session |
| `--session-dir <dir>`        | Custom session storage directory                       |
| `--no-session`               | Ephemeral mode; do not save                            |
| `--name <name>`, `-n <name>` | Set session display name at startup                    |

### Tool Options

| Option                                 | Description                                                    |
| -------------------------------------- | -------------------------------------------------------------- |
| `--tools <list>`, `-t <list>`          | Allowlist specific built-in, extension, and custom tools       |
| `--exclude-tools <list>`, `-xt <list>` | Disable specific built-in, extension, and custom tools         |
| `--no-builtin-tools`, `-nbt`           | Disable built-in tools but keep extension/custom tools enabled |
| `--no-tools`, `-nt`                    | Disable all tools                                              |

Built-in tools: `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`.

### Resource Options

| Option                       | Description                                          |
| ---------------------------- | ---------------------------------------------------- |
| `-e`, `--extension <source>` | Load an extension from path, npm, or git; repeatable |
| `--no-extensions`            | Disable extension discovery                          |
| `--skill <path>`             | Load a skill; repeatable                             |
| `--no-skills`                | Disable skill discovery                              |
| `--prompt-template <path>`   | Load a prompt template; repeatable                   |
| `--no-prompt-templates`      | Disable prompt template discovery                    |
| `--theme <path>`             | Load a theme; repeatable                             |
| `--no-themes`                | Disable theme discovery                              |
| `--no-context-files`, `-nc`  | Disable `AGENTS.md` and `CLAUDE.md` discovery        |

Combine `--no-*` with explicit flags to load exactly what you need, ignoring settings. Example:

```bash
sypi --no-extensions -e ./my-extension.ts
```

### Other Options

| Option                          | Description                                                         |
| ------------------------------- | ------------------------------------------------------------------- |
| `--system-prompt <text>`        | Replace default prompt; context files and skills are still appended |
| `--append-system-prompt <text>` | Append to system prompt                                             |
| `--verbose`                     | Force verbose startup                                               |
| `-a`, `--approve`               | Trust project-local files for this run                              |
| `-na`, `--no-approve`           | Ignore project-local files for this run                             |
| `-h`, `--help`                  | Show help                                                           |
| `-v`, `--version`               | Show version                                                        |

### File Arguments

Prefix files with `@` to include them in the message:

```bash
sypi @prompt.md "Answer this"
sypi -p @screenshot.png "What's in this image?"
sypi @code.ts @test.ts "Review these files"
```

### Examples

```bash
# Interactive with initial prompt
sypi "List all .ts files in src/"

# Non-interactive
sypi -p "Summarize this codebase"

# Non-interactive with piped stdin
cat README.md | sypi -p "Summarize this text"

# Named one-shot session
sypi --name "release audit" -p "Audit this repository"

# Different model
sypi --provider openai --model gpt-4o "Help me refactor"

# Model with provider prefix
sypi --model openai/gpt-4o "Help me refactor"

# Model with thinking level shorthand
sypi --model sonnet:high "Solve this complex problem"

# Read-only mode
sypi --tools read,grep,find,ls -p "Review the code"

# Disable one extension or built-in tool while keeping the rest available
sypi --exclude-tools ask_question
```

## Design Principles

SyPi keeps the core small and pushes workflow-specific behavior into extensions, skills, prompt templates, and packages.

It intentionally does not include built-in MCP, sub-agents, permission popups, plan mode, to-dos, or background bash. You can build or install those workflows as extensions or packages, or use external tools such as containers and tmux.

For the full rationale, read the [blog post](https://mariozechner.at/posts/2025-11-30-SyPi coding agent/).
