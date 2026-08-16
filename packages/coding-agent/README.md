# SyPi coding agent

SyPi is a terminal coding agent with interactive, print, JSON, RPC, and SDK
surfaces. Extend it with TypeScript [extensions](#extensions), [skills](#skills),
[prompt templates](#prompt-templates), [themes](#themes), and optional packages.

[Documentation](https://synthryn.com/sypi/) |
[Examples](https://synthryn.com/sypi/extend/extension-examples/) |
[Release notes](https://synthryn.com/sypi/releases/)

## Table of Contents

- [Quick Start](#quick-start)
- [Providers & Models](#providers--models)
- [Interactive Mode](#interactive-mode)
  - [Editor](#editor)
  - [Commands](#commands)
  - [Keyboard Shortcuts](#keyboard-shortcuts)
  - [Message Queue](#message-queue)
- [Sessions](#sessions)
  - [Branching](#branching)
  - [Compaction](#compaction)
- [Settings](#settings)
- [Context Files](#context-files)
- [Customization](#customization)
  - [Prompt Templates](#prompt-templates)
  - [Skills](#skills)
  - [Extensions](#extensions)
  - [Themes](#themes)
  - [SyPi Packages](#sypi-packages)
- [Programmatic Usage](#programmatic-usage)
- [Philosophy](#philosophy)
- [CLI Reference](#cli-reference)

---

## Quick Start

```bash
npm install -g --ignore-scripts @synthryn/sypi-coding-agent
```

`--ignore-scripts` disables dependency lifecycle scripts during install. SyPi does not require install scripts for normal npm installs.

Without `--ignore-scripts`, the optional `node-pty` dependency may run native
install or build tooling. npm treats it as optional, so a missing or failed
native build does not block the core install or runtime. Only PTY-backed
benchmark and native probes become unavailable; the rest of SyPi remains
available.

Authenticate with an API key:

```bash
export ANTHROPIC_API_KEY=sk-ant-...
sypi
```

Or use your existing subscription:

```bash
sypi
/login  # Then select provider
```

The default model has four tools: `read`, `write`, `edit`, and `bash`. It uses
these tools to complete requests. Add capabilities with [skills](#skills),
[prompt templates](#prompt-templates), [extensions](#extensions), or
[packages](#sypi-packages).

**Platform notes:** [Windows](docs/windows.md) | [Termux (Android)](docs/termux.md) | [tmux](docs/tmux.md) | [Herdr](docs/herdr.md) | [Terminal setup](docs/terminal-setup.md) | [Shell aliases](docs/shell-aliases.md)

---

## Providers & Models

For each built-in provider, SyPi maintains a list of tool-capable models. Configured provider catalogs refresh automatically; run `sypi update --models` to force an immediate refresh. Authenticate via subscription (`/login`) or API key, then select any model from that provider via `/model` (or Ctrl+L).

**Subscriptions:**

- Anthropic Claude Pro/Max
- OpenAI ChatGPT Plus/Pro (Codex)
- GitHub Copilot

**API keys:**

- Anthropic
- Ant Ling
- OpenAI
- Azure OpenAI
- DeepSeek
- NVIDIA NIM
- Google Gemini
- Google Vertex
- Amazon Bedrock
- Mistral
- Groq
- Cerebras
- Cloudflare AI Gateway
- Cloudflare Workers AI
- xAI
- OpenRouter
- Vercel AI Gateway
- ZAI Coding Plan (Global)
- ZAI Coding Plan (China)
- OpenCode Zen
- OpenCode Go
- Hugging Face
- Fireworks
- Together AI
- Kimi For Coding
- MiniMax
- Xiaomi MiMo
- Xiaomi MiMo Token Plan (China)
- Xiaomi MiMo Token Plan (Amsterdam)
- Xiaomi MiMo Token Plan (Singapore)

SyPi also supports the llama.cpp router server. Configure it with `/login llama.cpp`, manage downloads and loaded models with `/llama`, then select a loaded model with `/model`. See [docs/llama-cpp.md](docs/llama-cpp.md) for setup and usage.

See [docs/providers.md](docs/providers.md) for other provider setup instructions.

**Custom providers & models:** Add providers via `~/.sypi/models.json` if they speak a supported API (OpenAI, Anthropic, Google). For custom APIs or OAuth, use extensions. See [docs/models.md](docs/models.md) and [docs/custom-provider.md](docs/custom-provider.md).

---

## Interactive Mode

<p align="center"><img src="docs/images/interactive-mode.png" alt="Interactive Mode" width="600"></p>

The interface from top to bottom:

- **Startup header** - Shows focused shortcuts, loaded AGENTS.md files, prompt templates, skills, and extensions
- **Messages** - User messages, assistant responses, tool calls and results, notifications, errors, and extension UI
- **Editor** - Input area; border color indicates the thinking level
- **Footer** - Working directory, session name, total token/cache usage (`↑` input, `↓` output, `R` cache read, `W` cache write, `CH` latest cache hit rate), running cost for the main session and subagents, context usage, current model. Totals include assistant responses, usage reported by tools, and summary generation.

The editor can be temporarily replaced by other UI, like built-in `/settings` or custom UI from extensions (e.g., a Q&A tool that lets the user answer model questions in a structured format). [Extensions](#extensions) can also replace the editor, add widgets above/below it, a status line, custom footer, or overlays.

### Editor

| Feature            | How                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------- |
| Context            | Type `@` for files, diff, diagnostics, clipboard, latest output, or indexed symbols          |
| Path completion    | Tab to complete paths                                                                        |
| Multi-line         | Shift+Enter (or Ctrl+Enter on Windows Terminal)                                              |
| External editor    | Ctrl+G opens `externalEditor`, `$VISUAL`, `$EDITOR`, Notepad on Windows, or `nano` elsewhere |
| Clipboard          | Ctrl+V to paste an image or text (Alt+V on Windows), or drag images onto terminal            |
| Skills             | Type `$` to fuzzy-search installed skills                                                    |
| SyPi commands      | Type `/` to fuzzy-search built-in, installed extension, and prompt-template commands         |
| Inherited commands | Type `>` to fuzzy-search commands imported from supported external agent configurations      |
| Bash commands      | Type `!` for recent commands and project scripts; `!!` excludes output from model context    |
| Quick access       | On empty input, `?` opens help and `=` opens live controls; Ctrl+R searches sent input       |

Standard editing keybindings for delete word, undo, etc. See [docs/keybindings.md](docs/keybindings.md).

The model, effort, profile, plan, context, and usage sections of the footer are clickable. Each
opens the same picker or settings destination available from the keyboard.

### Commands

Type `/` in the editor to search built-in commands, installed [extension](#extensions) commands,
and native [prompt templates](#prompt-templates). Official, optional, and third-party SyPi
extensions all use this palette. Type `>` to search commands inherited from supported external
agent configurations; choosing one invokes its `/name` command. Type `:` to search settings by
name, category, or current value and deep-link to the selected row. [Skills](#skills) are available
as `$name`.

| Command                       | Description                                                                |
| ----------------------------- | -------------------------------------------------------------------------- |
| `/login`, `/logout`           | Manage provider credentials                                                |
| [`/llama`](docs/llama-cpp.md) | Download, load, and unload llama.cpp router models                         |
| `/model`                      | Switch models                                                              |
| `/settings`                   | Thinking level, theme, message delivery, transport                         |
| `/resume`                     | Pick from previous sessions                                                |
| `/new`                        | Start a new session                                                        |
| `/name <name>`                | Set session display name                                                   |
| `/session`                    | Show session stats and choose import or export                             |
| `/history`                    | Browse recent turns: `t` navigate, `f` fork, or `r` restore files          |
| `/tree`                       | Open the history board with navigation as the default (`/history tree`)    |
| `/trust`                      | Save project trust decision for future sessions (restart required)         |
| `/fork`                       | Open the history board with fork as the default (`/history fork`)          |
| `/clone`                      | Duplicate the current active branch into a new session                     |
| `/compact [prompt]`           | Manually compact context, optional custom instructions                     |
| `/reload`                     | Reload keybindings, extensions, skills, prompts, themes, and context files |
| `/exit`                       | Exit SyPi (`/quit` is a compatibility alias)                               |

Bare `/export` and `/import` open `/session`; choose the action and enter its path in the board.

### Keyboard Shortcuts

Controls show relevant shortcuts inline. Customize them via `~/.sypi/keybindings.json`; see [docs/keybindings.md](docs/keybindings.md).

**Commonly used:**

| Key                   | Action                                  |
| --------------------- | --------------------------------------- |
| Ctrl+C                | Clear editor                            |
| Ctrl+C twice          | Quit                                    |
| Escape                | Cancel/abort                            |
| Escape twice          | Open `/history tree`                    |
| Ctrl+L                | Open model selector                     |
| Ctrl+P / Shift+Ctrl+P | Cycle available models forward/backward |
| Shift+Tab             | Cycle thinking level                    |
| Ctrl+O                | Collapse/expand tool output             |
| Ctrl+T                | Collapse/expand thinking blocks         |
| Ctrl+X                | Copy the last assistant message         |

### Message Queue

Submit messages while the agent is working:

- **Enter** queues a _steering_ message, delivered after the current assistant turn finishes executing its tool calls
- **Alt+Enter** queues a _follow-up_ message, delivered only after the agent finishes all work
- **Escape** aborts and restores queued messages to editor
- **Alt+Up** retrieves queued messages back to editor

On Windows Terminal, `Alt+Enter` is fullscreen by default. Remap it in [docs/terminal-setup.md](docs/terminal-setup.md) so SyPi can receive the follow-up shortcut.

Configure delivery in [settings](docs/settings.md): `steeringMode` and `followUpMode` can be `"one-at-a-time"` (default, waits for response) or `"all"` (delivers all queued at once). `transport` selects provider transport preference (`"sse"`, `"websocket"`, or `"auto"`) for providers that support multiple transports.

---

## Sessions

Sessions are stored as JSONL files with a tree structure. Each entry has an `id` and `parentId`, enabling in-place branching without creating new files. See [docs/session-format.md](docs/session-format.md) for file format.

### Management

Sessions auto-save to `~/.sypi/sessions/` organized by working directory.

```bash
sypi -c                  # Continue most recent session
sypi -r                  # Browse and select from past sessions
sypi --no-session        # Ephemeral mode (don't save)
sypi --name "my task"    # Set session display name at startup
sypi --session <path|id> # Use specific session file or ID
sypi --fork <path|id>    # Fork specific session file or ID into a new session
```

Use `/session` in interactive mode to see the current session ID before reusing it with `--session <id>` or `--fork <id>`.

### Branching

**`/history`** - Open a flat, latest-first list of user turns. The active path comes first and alternate-path turns follow without tree chrome. Select a prompt, then press `t` to navigate, `f` to fork, or `r` to restore files. Enter navigates by default; `/history files`, `/history tree`, and `/history fork` remain direct routes.

**`/tree`** - Hidden compatibility route to `/history tree`. It opens the same recent-turn list with navigation as the default. Select any previous prompt to continue from there or switch paths; all history remains in one session file.

**`/fork`** - Hidden compatibility route to `/history fork`. It opens the same recent-turn list with forking as the default. Select a prompt to create a new session file, copying the path up to that point and placing the prompt in the editor for modification.

**`/clone`** - Duplicate the current active branch into a new session file at the current position. The new session keeps the full active-path history and opens with an empty editor.

**`--fork <path|id>`** - Fork an existing session file or partial session UUID directly from the CLI. This copies the full source session into a new session file in the current project.

### Compaction

Long sessions can exhaust context windows. Compaction summarizes older messages while keeping recent ones.

**Manual:** `/compact` or `/compact <custom instructions>`

**Automatic:** Enabled by default. Triggers on context overflow (recovers and retries) or when approaching the limit (proactive). Configure via `/settings` or `settings.json`.

Compaction is lossy. The full history remains in the JSONL file; use `/tree` to revisit. Customize compaction behavior via [extensions](#extensions). See [docs/compaction.md](docs/compaction.md) for internals.

---

## Settings

Use `/settings` to modify common options, or edit JSON files directly:

| Location                | Scope                      |
| ----------------------- | -------------------------- |
| `~/.sypi/settings.json` | Global (all projects)      |
| `.sypi/settings.json`   | Project (overrides global) |

See [docs/settings.md](docs/settings.md) for all options.

### Project Trust

On interactive startup, SyPi asks before trusting a project folder that contains project-local settings, resources, or project `.agents/skills` and has no saved decision for the folder or a parent folder in `~/.sypi/trust.json`. Trusting a project allows SyPi to load `.sypi/settings.json` and `.sypi` resources, install missing project packages, and execute project extensions.

Before the trust decision, SyPi loads only context files, user/global extensions, and CLI `-e` extensions so they can handle the `project_trust` event. Project-local extensions, project package-managed extensions, and project settings are loaded only after the project is trusted. This split also applies when switching to a session from a different cwd whose trust has not been resolved in the current process.

Non-interactive modes (`-p`, `--mode json`, and `--mode rpc`) do not show a trust prompt. Without an applicable saved trust decision, they use `defaultProjectTrust` from global settings: `ask` (default) and `never` ignore those project resources, while `always` trusts them. Pass `--approve`/`-a` or `--no-approve`/`-na` to override project trust for one run.

If no extension or saved decision applies, `defaultProjectTrust` controls the fallback behavior. Set it to `"ask"`, `"always"`, or `"never"` in `~/.sypi/settings.json`, or change it with `/settings`.

`sypi config` and package commands use the same project trust flow, except `sypi update` never prompts. Pass `--approve` to trust project-local settings for one command or `--no-approve` to ignore them.

Use `/trust` in interactive mode to save a project trust decision for future sessions, including trust for the immediate parent folder. It writes `~/.sypi/trust.json` only; the current session is not reloaded, so restart SyPi for changes to take effect.

### Provider attribution and offline mode

`enableInstallTelemetry` controls optional attribution headers on OpenRouter, Cloudflare, and direct NVIDIA NIM requests, which identify this coding agent as the source of the traffic. It is off by default. No install or update ping is sent, and no usage is reported anywhere. Enable it by setting `enableInstallTelemetry` to `true` in `settings.json`, or by setting `SYPI_TELEMETRY=1`.

Use `--offline` or `SYPI_OFFLINE=1` to disable startup network operations, including package update checks. Attribution headers ride on provider requests rather than startup, so `enableInstallTelemetry` is what turns those off.

---

## Context Files

SyPi loads `AGENTS.md` (or `CLAUDE.md`) at startup from:

- `~/.sypi/AGENTS.md` (global)
- Parent directories (walking up from cwd)
- Current directory

Use for project instructions (`AGENTS.md`/`CLAUDE.md`), conventions, common commands. All matching files are concatenated.

Disable context file loading with `--no-context-files` (or `-nc`).

### System Prompt

Replace the default system prompt with `.sypi/SYSTEM.md` (project) or `~/.sypi/SYSTEM.md` (global). Append without replacing via `APPEND_SYSTEM.md`.

---

## Customization

### Prompt Templates

Reusable prompts as Markdown files. Type `/name` to expand.

```markdown
<!-- ~/.sypi/prompts/review.md -->

Review this code for bugs, security issues, and performance problems.
Focus on: {{focus}}
```

Place in `~/.sypi/prompts/`, `.sypi/prompts/`, or a [SyPi package](#sypi-packages) to share with others. See [docs/prompt-templates.md](docs/prompt-templates.md).

### Skills

On-demand capability packages following the [Agent Skills standard](https://agentskills.io). Invoke via `$name` or let the agent load them automatically.

```markdown
<!-- ~/.sypi/skills/my-skill/SKILL.md -->

# My Skill

Use this skill when the user asks about X.

## Steps

1. Do this
2. Then that
```

Place in `~/.sypi/skills/`, `~/.agents/skills/`, `.sypi/skills/`, or `.agents/skills/` (from `cwd` up through parent directories) or a [SyPi package](#sypi-packages) to share with others. See [docs/skills.md](docs/skills.md).

### Extensions

TypeScript modules that extend SyPi with custom tools, commands, keyboard shortcuts, event handlers, and UI components.

```typescript
export default function (api: ExtensionAPI) {
  api.registerTool({ name: "deploy", ... });
  api.registerCommand("stats", { ... });
  api.on("tool_call", async (event, ctx) => { ... });
}
```

The default export can also be `async`. SyPi waits for async extension factories before startup continues, which is useful for one-time initialization such as fetching remote model lists before provider registration.

**What's possible:**

- Custom tools (or replace built-in tools entirely)
- Sub-agents and plan mode
- Custom compaction and summarization
- Permission gates and path protection
- Custom editors and UI components
- Status lines, headers, footers
- Git checkpointing and auto-commit
- SSH and sandbox execution
- MCP server integration
- Customize SyPi appearance and behavior
- Other extension capabilities

Place in `~/.sypi/extensions/`, `.sypi/extensions/`, or a [SyPi package](#sypi-packages) to share with others. See [docs/extensions.md](docs/extensions.md) and the [extension examples](https://synthryn.com/sypi/extend/extension-examples/).

### Themes

Built-in: `dark`, `light`. Themes hot-reload: modify the active theme file and SyPi immediately applies changes.

Place in `~/.sypi/themes/`, `.sypi/themes/`, or a [SyPi package](#sypi-packages) to share with others. See [docs/themes.md](docs/themes.md).

### SyPi Packages

Bundle and share extensions, skills, prompts, and themes via npm or git.

> **Security:** SyPi packages run with full system access. Extensions execute arbitrary code, and skills can instruct the model to perform any action including running executables. Review source code before installing third-party packages.

```bash
sypi install npm:@foo/sypi-tools
sypi install npm:@foo/sypi-tools@1.2.3      # pinned version
sypi install git:github.com/user/repo
sypi install git:github.com/user/repo@v1  # tag or commit
sypi install git:git@github.com:user/repo
sypi install git:git@github.com:user/repo@v1  # tag or commit
sypi install https://github.com/user/repo
sypi install https://github.com/user/repo@v1      # tag or commit
sypi install ssh://git@github.com/user/repo
sypi install ssh://git@github.com/user/repo@v1    # tag or commit
sypi remove npm:@foo/sypi-tools
sypi uninstall npm:@foo/sypi-tools          # alias for remove
sypi list
sypi update                               # update SyPi only
sypi update --all                         # update SyPi and packages
sypi update --extensions                  # update packages only
sypi update --models                      # refresh model catalogs only
sypi update --self                        # update SyPi only
sypi update --self --force                # reinstall SyPi even if current
sypi update npm:@foo/sypi-tools             # update one package
sypi config                               # enable/disable extensions, skills, prompts, themes
```

Packages install to `~/.sypi/git/` (git) or `~/.sypi/npm/` (npm). Use `-l` for project-local installs (`.sypi/git/`, `.sypi/npm/`). Git `@ref` values are pinned tags or commits; pinned packages are skipped by `sypi update --extensions` and `sypi update --all`, so use `sypi install git:host/user/repo@new-ref` to move an existing package to a new ref. Git packages install dependencies with `npm install --omit=dev` by default, so runtime deps must be listed under `dependencies`; when `npmCommand` is configured, git packages use plain `install` for compatibility with wrappers. If you use a Node version manager and want package installs to reuse a stable npm context, set `npmCommand` in `settings.json`, for example `["mise", "exec", "node@20", "--", "npm"]`.

Create a package by adding a `sypi` key to `package.json`:

```json
{
  "name": "my-sypi-package",
  "sypi": {
    "extensionApi": ">=0.1 <1.0",
    "extensions": ["./extensions/index.ts"],
    "skills": ["./skills"],
    "prompts": ["./prompts"],
    "themes": ["./themes"]
  }
}
```

Optional packages declare both `extensionApi` and a non-empty `extensions`
list. Product metadata is a separate shape: only the product package declares
`"sypi": { "stateDir": ".sypi" }`. Legacy shadow fields are rejected.

Without a `sypi` manifest, SyPi auto-discovers from conventional directories (`extensions/`, `skills/`, `prompts/`, `themes/`).

See [docs/packages.md](docs/packages.md).

---

## Programmatic Usage

### SDK

```typescript
import { createAgentSession, ModelRuntime, SessionManager } from "@synthryn/sypi-coding-agent";

const modelRuntime = await ModelRuntime.create();
const { session } = await createAgentSession({
  sessionManager: SessionManager.inMemory(),
  modelRuntime,
});

await session.prompt("What files are in the current directory?");
```

For advanced multi-session runtime replacement, use `createAgentSessionRuntime()` and `AgentSessionRuntime`.

See [docs/sdk.md](docs/sdk.md) and the [SDK examples](https://synthryn.com/sypi/build/sdk-examples/).

### RPC Mode

For non-Node.js integrations, use RPC mode over stdin/stdout:

```bash
sypi --mode rpc
```

RPC mode uses strict LF-delimited JSONL framing. Clients must split records on `\n` only. Do not use generic line readers like Node `readline`, which also split on Unicode separators inside JSON payloads.

See [docs/rpc.md](docs/rpc.md) for the protocol.

---

## Philosophy

SyPi is extensible and does not impose a workflow. Features that other tools
provide can be built with [extensions](#extensions), [skills](#skills), or
installed from third-party [SyPi packages](#sypi-packages). The core remains
minimal while supporting additional workflows.

**No MCP.** Build CLI tools with READMEs (see [Skills](#skills)), or build an extension that adds MCP support.

**No sub-agents.** Spawn SyPi instances with tmux, add sub-agent support with
[extensions](#extensions), or install a package that provides it.

**No permission popups.** Run in a container or add a confirmation flow with
[extensions](#extensions) that matches the environment and security
requirements.

**No plan mode.** Write plans to files, or build it with [extensions](#extensions), or install a package.

**No built-in to-dos.** A `TODO.md` file or an [extension](#extensions) can
provide task tracking.

**No background bash.** Use tmux. Full observability, direct interaction.

Read the extension, skill, and package guides for configuration details.

---

## CLI Reference

```bash
sypi [options] [@files...] [messages...]
```

### Package Commands

```bash
sypi install <source> [-l]     # Install package, -l for project-local
sypi remove <source> [-l]      # Remove package
sypi uninstall <source> [-l]   # Alias for remove
sypi update [source|self]      # Update SyPi or one package source
sypi update --all              # Update SyPi and packages
sypi update --extensions       # Update packages only
sypi update --models           # Refresh model catalogs only
sypi update --self             # Update SyPi only
sypi update --self --force     # Reinstall SyPi even if current
sypi update --extension <src>  # Update one package
sypi list                      # List installed packages
sypi config                    # Enable/disable package resources
```

`sypi config` and project package commands accept `--approve`/`--no-approve` to trust or ignore project-local settings for one command. `sypi update` never prompts for project trust.

### Modes

| Flag                  | Description                                                        |
| --------------------- | ------------------------------------------------------------------ |
| (default)             | Interactive mode                                                   |
| `-p`, `--print`       | Print response and exit                                            |
| `--mode json`         | Output all events as JSON lines (see [docs/json.md](docs/json.md)) |
| `--mode rpc`          | RPC mode for process integration (see [docs/rpc.md](docs/rpc.md))  |
| `--export <in> [out]` | Export session to HTML                                             |

In print mode, SyPi also reads piped stdin and merges it into the initial prompt:

```bash
cat README.md | sypi -p "Summarize this text"
```

### Model Options

| Option                   | Description                                                             |
| ------------------------ | ----------------------------------------------------------------------- |
| `--provider <name>`      | Provider (anthropic, openai, google, etc.)                              |
| `--model <pattern>`      | Model pattern or ID (supports `provider/id` and optional `:<thinking>`) |
| `--api-key <key>`        | API key (overrides env vars)                                            |
| `--thinking <level>`     | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`               |
| `--list-models [search]` | List available models                                                   |

### Session Options

| Option                       | Description                                                   |
| ---------------------------- | ------------------------------------------------------------- |
| `-c`, `--continue`           | Continue most recent session                                  |
| `-r`, `--resume`             | Browse and select session                                     |
| `--session <path\|id>`       | Use specific session file or partial UUID                     |
| `--fork <path\|id>`          | Fork specific session file or partial UUID into a new session |
| `--session-dir <dir>`        | Custom session storage directory                              |
| `--no-session`               | Ephemeral mode (don't save)                                   |
| `--name <name>`, `-n <name>` | Set session display name at startup                           |

### Tool Options

| Option                                 | Description                                                                |
| -------------------------------------- | -------------------------------------------------------------------------- |
| `--tools <list>`, `-t <list>`          | Allowlist specific tool names across built-in, extension, and custom tools |
| `--exclude-tools <list>`, `-xt <list>` | Disable specific tool names across built-in, extension, and custom tools   |
| `--no-builtin-tools`, `-nbt`           | Disable built-in tools by default but keep extension/custom tools enabled  |
| `--no-tools`, `-nt`                    | Disable all tools by default                                               |

Available built-in tools: `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`

### Resource Options

| Option                       | Description                                            |
| ---------------------------- | ------------------------------------------------------ |
| `-e`, `--extension <source>` | Load extension from path, npm, or git (repeatable)     |
| `--no-extensions`            | Disable extension discovery                            |
| `--skill <path>`             | Load skill (repeatable)                                |
| `--no-skills`                | Disable skill discovery                                |
| `--prompt-template <path>`   | Load prompt template (repeatable)                      |
| `--no-prompt-templates`      | Disable prompt template discovery                      |
| `--theme <path>`             | Load theme (repeatable)                                |
| `--no-themes`                | Disable theme discovery                                |
| `--no-context-files`, `-nc`  | Disable AGENTS.md and CLAUDE.md context file discovery |

Combine `--no-*` with explicit flags to load exactly what you need, ignoring settings.json (e.g., `--no-extensions -e ./my-ext.ts`).

### Other Options

| Option                          | Description                                                      |
| ------------------------------- | ---------------------------------------------------------------- |
| `--system-prompt <text>`        | Replace default prompt (context files and skills still appended) |
| `--append-system-prompt <text>` | Append to system prompt                                          |
| `--verbose`                     | Force verbose startup                                            |
| `-a`, `--approve`               | Trust project-local files for this run                           |
| `-na`, `--no-approve`           | Ignore project-local files for this run                          |
| `-h`, `--help`                  | Show help                                                        |
| `-v`, `--version`               | Show version                                                     |

### File Arguments

Prefix files with `@` to include in the message:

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

# Model with provider prefix (no --provider needed)
sypi --model openai/gpt-4o "Help me refactor"

# Model with thinking level shorthand
sypi --model sonnet:high "Solve this complex problem"

# Read-only mode
sypi --tools read,grep,find,ls -p "Review the code"

# Disable one extension or built-in tool while keeping the rest available
sypi --exclude-tools ask_question

# High thinking level
sypi --thinking high "Solve this complex problem"
```

### Environment Variables

| Variable                        | Description                                                                                                                                                                                    |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SYPI_CODING_AGENT`             | Set to `true` by the CLI and RPC entry points so child processes can detect that they run inside SyPi                                                                                          |
| `SYPI_CODING_AGENT_DIR`         | Override config directory (default: `~/.sypi`)                                                                                                                                                 |
| `SYPI_CODING_AGENT_SESSION_DIR` | Override session storage directory (overridden by `--session-dir`)                                                                                                                             |
| `SYPI_PACKAGE_DIR`              | Override package directory (useful for Nix/Guix where store paths tokenize poorly)                                                                                                             |
| `SYPI_OFFLINE`                  | Disable startup network operations, including update checks and package update checks                                                                                                          |
| `SYPI_PROFILE`                  | Save an interactive CPU, event-loop, and TUI profile on exit when set to `1`/`true`/`yes`                                                                                                      |
| `SYPI_TELEMETRY`                | Override the `enableInstallTelemetry` setting, which controls provider attribution headers. Use `1`/`true`/`yes` to enable or `0`/`false`/`no` to disable. This does not disable update checks |
| `SYPI_CACHE_RETENTION`          | Set to `long` for extended prompt cache (Anthropic: 1h, OpenAI: 24h)                                                                                                                           |
| `VISUAL`, `EDITOR`              | Fallback external editor for Ctrl+G when `externalEditor` is unset; defaults to Notepad on Windows and `nano` elsewhere                                                                        |

Commands run by the LLM-callable bash tool also receive current session metadata:

| Variable               | Description                                               |
| ---------------------- | --------------------------------------------------------- |
| `SYPI_SESSION_ID`      | Current session ID                                        |
| `SYPI_SESSION_FILE`    | Absolute session JSONL path; unset for ephemeral sessions |
| `SYPI_PROVIDER`        | Currently selected model provider                         |
| `SYPI_MODEL`           | Currently selected model ID                               |
| `SYPI_REASONING_LEVEL` | Current effective reasoning level                         |

These values are resolved when each command starts. See [Environment Variables](docs/environment-variables.md#bash-tool-session-environment) for semantics, examples, and custom-tool opt-out.

---

## Contributing & Development

See [CONTRIBUTING.md](../../CONTRIBUTING.md) for guidelines and [docs/development.md](docs/development.md) for setup, forking, and debugging.

## License

MIT

## See Also

- [@synthryn/sypi-ai](https://www.npmjs.com/package/@synthryn/sypi-ai): Core LLM toolkit
- [@synthryn/sypi-agent-core](https://www.npmjs.com/package/@synthryn/sypi-agent-core): Agent framework
- [@synthryn/sypi-tui](https://www.npmjs.com/package/@synthryn/sypi-tui): Terminal UI components
