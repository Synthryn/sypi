# SyPi

A terminal coding agent with a web-like interface: chat, rendered Markdown, diffs, tool cards, a
command palette and a settings page, drawn by the SyTUI engine.

![SyPi working through a task: a todo list, a tool call, an edit approval and the test run](docs/public/media/hero.gif)

SyPi is in alpha. [What works](docs/capability-support.md) lists what is supported, partial or
not supported. Its permission prompts are not an OS sandbox.

## Install

```sh
curl -fsSL https://synthryn.com/sypi/install | sh
```

or

```sh
npm i -g @synthryn/sypi
brew install synthryn/tap/sypi
```

Requires Node.js 22.22.3+, 24.15+ or 26, and git 2.31 or newer. On Windows, install inside WSL2; native Windows is not yet
available.

## Quick start

1. Run `sypi` in your project folder.
2. Follow the first-run setup to create a profile and sign in to a provider (`/onboarding` runs it
   again, `/login` adds a provider).
3. Pick a model with `/model`.
4. Type a task and press Enter. `/` lists commands, `@` mentions a file, Esc stops the task.

## Features

### Chat that reads well

Replies render as Markdown with code blocks, lists and tables. Tool calls are cards you can fold.

![A reply with a highlighted code block, a list, a quote and a table](docs/public/media/chat.png)

### Review changes before they land

See an edit as a diff, keep or drop it change by change, then approve or deny. Your keep and revert
marks stay over a restart, and after a revert the next prompt tells the agent about it.

![A diff waiting for review, with the Apply and Deny buttons](docs/public/media/diff.png)

### Command palette

Ctrl+K searches commands, sessions, settings, profiles and messages.

![Searching the command palette](docs/public/media/palette.gif)

### Settings page

Keys, themes, the status line and behaviour are settings you can search and change in the app.

![Searching the settings page](docs/public/media/settings.gif)

### Themes and minimal mode

Switch theme with `/theme`. `/ui` switches between the full interface, a minimal
scrolling-transcript look and a zen layout without sidebars.

| Paper theme                                                         | Minimal interface                                     |
| ------------------------------------------------------------------- | ----------------------------------------------------- |
| ![SyPi in the light Paper theme](docs/public/media/theme-paper.png) | ![The minimal interface](docs/public/media/modes.png) |

Optional packages add more, such as lazygit and Neovim in side panes.

## Documentation

<https://synthryn.com/sypi/docs/>

To build from source, see [development](docs/development.md).

## License

MIT
