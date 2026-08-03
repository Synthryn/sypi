# Quickstart

This page gets you from install to a useful first sypi session.

## Install

SyPi is distributed as an npm package:

```bash
npm install -g --ignore-scripts @synthryn/sypi-coding-agent
```

`--ignore-scripts` disables dependency lifecycle scripts during install. SyPi does not require install scripts for normal npm installs.

### Uninstall

Use the package manager that installed sypi. The curl installer uses npm globally, so curl and npm installs are removed with npm:

```bash
# curl installer or npm install -g
npm uninstall -g @synthryn/sypi-coding-agent

# pnpm
pnpm remove -g @synthryn/sypi-coding-agent

# Yarn
yarn global remove @synthryn/sypi-coding-agent

# Bun
bun uninstall -g @synthryn/sypi-coding-agent
```

Uninstalling sypi leaves settings, credentials, sessions, and installed sypi packages in `~/.sypi/`.

Then start sypi in the project directory you want it to work on:

```bash
cd /path/to/project
sypi
```

## Authenticate

SyPi can use subscription providers through `/login`, or API-key providers through environment variables or the auth file.

### Option 1: subscription login

Start sypi and run:

```text
/login
```

Then select a provider. Built-in subscription logins include Claude Pro/Max, ChatGPT Plus/Pro (Codex), and GitHub Copilot.

### Option 2: API key

Set an API key before launching sypi:

```bash
export ANTHROPIC_API_KEY=sk-ant-...
sypi
```

You can also run `/login` and select an API-key provider to store the key in `~/.sypi/auth.json`.

See [Providers](providers.md) for all supported providers, environment variables, and cloud-provider setup.

## First session

Once sypi starts, type a request and press Enter:

```text
Summarize this repository and tell me how to run its checks.
```

By default, sypi gives the model four tools:

- `read` - read files
- `write` - create or overwrite files
- `edit` - patch files
- `bash` - run shell commands

Additional built-in read-only tools (`grep`, `find`, `ls`) are available through tool options. SyPi runs in your current working directory and can modify files there. Use git or another checkpointing workflow if you want easy rollback.

## Give sypi project instructions

SyPi loads context files at startup. Add an `AGENTS.md` file to tell it how to work in a project:

```markdown
# Project Instructions

- Run `npm run check` after code changes.
- Do not run production migrations locally.
- Keep responses concise.
```

SyPi loads:

- `~/.sypi/AGENTS.md` for global instructions
- `AGENTS.md` or `CLAUDE.md` from parent directories and the current directory

Restart sypi, or run `/reload`, after changing context files.

## Common things to try

### Reference files

Type `@` in the editor to fuzzy-search files, or pass files on the command line:

```bash
sypi @README.md "Summarize this"
sypi @src/app.ts @src/app.test.ts "Review these together"
```

Images or text can be pasted with Ctrl+V (Alt+V on Windows); images can also be dragged into supported terminals.

### Run shell commands

In interactive mode:

```text
!npm run lint
```

The command output is sent to the model. Use `!!command` to run a command without adding its output to the model context.

### Switch models

Use `/model` or Ctrl+L to choose a model. Use Shift+Tab to cycle thinking level. Use Ctrl+P / Shift+Ctrl+P to cycle through available models.

### Continue later

Sessions are saved automatically:

```bash
sypi -c                  # Continue most recent session
sypi -r                  # Browse previous sessions
sypi --name "my task"    # Set session display name at startup
sypi --session <path|id> # Open a specific session
```

Inside sypi, use `/resume`, `/new`, `/tree`, `/fork`, and `/clone` to manage sessions.

### Non-interactive mode

For one-shot prompts:

```bash
sypi -p "Summarize this codebase"
cat README.md | sypi -p "Summarize this text"
sypi -p @screenshot.png "What's in this image?"
```

Use `--mode json` for JSON event output or `--mode rpc` for process integration.

## Next steps

- [Using SyPi](usage.md) - interactive mode, slash commands, sessions, context files, and CLI reference.
- [Providers](providers.md) - authentication and model setup.
- [Settings](settings.md) - global and project configuration.
- [Keybindings](keybindings.md) - shortcuts and customization.
- [SyPi Packages](packages.md) - install shared extensions, skills, prompts, and themes.

Platform notes: [Windows](windows.md), [Termux](termux.md), [tmux](tmux.md), [Terminal setup](terminal-setup.md), [Shell aliases](shell-aliases.md).
