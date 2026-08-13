# Slash commands

Every command you can type in a session, what it does, and which extension owns it.

Type `/` at the start of a message to open the palette. It filters as you type. `tab` completes the
highlighted match, `enter` accepts it, `esc` closes the palette and keeps your text.

SyPi registers 42 commands and 8 aliases. A command whose owner is an optional extension appears
only after you install that extension.

## Every command

| Command                                                  | What it does                                                                      | Comes from                   |
| -------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------- |
| `/agents`                                                | opens the subagent roster; `/agents ultra [on\|off]` toggles orchestration mode   | `sypi-subagents`             |
| `/ast-edit install`                                      | installs the pinned ast-grep binary                                               | `sypi-ast-edit` (optional)   |
| `/atlassian`                                             | opens the Atlassian board: sign-in state, scopes, tools, write step-up            | `sypi-atlassian` (optional)  |
| `/budget`                                                | prefix budget, conversation window, and prompt-cache state                        | `sypi-budget`                |
| `/compact`                                               | shortens this session by summarising the older turns                              | built in                     |
| `/debug`                                                 | writes a debug log                                                                | built in                     |
| `/doctor`                                                | read-only health facts for credentials, runtime, workspace, and optional features | `sypi-doctor`                |
| `/effort [<level>]`                                      | sets the effort level                                                             | built in                     |
| `/exit`                                                  | leaves SyPi                                                                       | built in                     |
| `/export [path]`                                         | saves the session as HTML, or as `.jsonl`                                         | built in                     |
| `/extensions`                                            | installs or removes optional extensions, by name or by source                     | `sypi-ext`                   |
| `/fork`                                                  | opens the history board with fork as the default; hidden compatibility route      | built in                     |
| `/git`                                                   | opens the installed lazygit workspace over SyPi for the current project           | `sypi-lazygit` (optional)    |
| `/goal [<text> \| clear \| done]`                        | shows, sets, or clears the standing goal                                          | `sypi-goal`                  |
| `/history [files\|tree\|fork]`                           | opens one history board; `t` navigates, `f` forks, and `r` restores files         | `sypi-checkpoint`            |
| `/import <path>`                                         | opens a session file                                                              | built in                     |
| `/login [<provider>]`                                    | signs in to a model provider                                                      | built in                     |
| `/logout`                                                | signs out of a provider                                                           | built in                     |
| `/mcp`                                                   | the MCP server board: `enter` reconnect, `a` add, `d` remove                      | `sypi-mcp`                   |
| `/md <file.md>`                                          | renders a markdown file inline                                                    | `sypi-view` (optional)       |
| `/memory [<query> \| forget <id>]`                       | lists, searches, or deletes saved notes                                           | `sypi-memory` (optional)     |
| `/model [<provider/model>]`                              | chooses the model                                                                 | built in                     |
| `/mysql`                                                 | manages MySQL connections: add, test, inspect, unlock production                  | `sypi-mysql` (optional)      |
| `/name <name>`                                           | names this session                                                                | built in                     |
| `/new`                                                   | starts a new session                                                              | built in                     |
| `/plan [<task> \| show \| approve \| clear]`             | drafts a tagged task group; approval adds its steps to the shared `/tasks` board  | `sypi-plan`                  |
| `/provider`                                              | pins an OpenRouter upstream per model                                             | `sypi-openrouter` (optional) |
| `/reload`                                                | rereads keybindings, extensions, skills, prompts, themes, and context files       | built in                     |
| `/report [<text>]`                                       | files a bug report, or opens the reports board                                    | `sypi-report`                |
| `/resume`                                                | opens another session                                                             | built in                     |
| `/review <base> against <compare>`                       | read-only diff of what one branch adds over another                               | built in                     |
| `/schedule`                                              | reviews scheduled prompts; `/schedule list` prints them                           | `sypi-scheduler` (optional)  |
| `/session`                                               | manages sessions                                                                  | built in                     |
| `/settings [<category>]`                                 | opens the Settings screen                                                         | built in                     |
| `/skills`                                                | lists, installs, or toggles skills                                                | `sypi-skills`                |
| `/slop`                                                  | scans the repository or a diff for AI-slop tells                                  | `sypi-slop` (optional)       |
| `/tasks board\|list\|show\|create\|move\|assign\|commit` | the shared markdown board for plan groups and standalone tasks                    | `sypi-plan`                  |
| `/theme <name>`                                          | applies a theme by name                                                           | `sypi-theme`                 |
| `/tokens [spend\|audit\|savings\|metered\|routing]`      | what is filling the context, and what is saving it                                | `sypi-context`               |
| `/tree`                                                  | opens the history board with navigation as the default; hidden route              | built in                     |
| `/trust`                                                 | records a project trust decision                                                  | built in                     |
| `/undo [older\|newer\|ref]`                              | hidden compatibility route to `/history files`                                    | `sypi-checkpoint`            |

`/history` is the shared history command. Bare `/history` opens one session board: select a point, then use `t` to navigate, `f` to fork from a user message, or `r` to open bidirectional file restore. Enter navigates by default. `/history files`, `/history tree`, and `/history fork` remain direct routes; `/undo` remains a hidden files-only compatibility command and does not rewind the conversation.

`/debug` is hidden from autocomplete. Type it in full.

## Aliases

| Alias           | Runs                                  |
| --------------- | ------------------------------------- |
| `/clone`        | `/fork`                               |
| `/config`       | `/settings`                           |
| `/context`      | `/tokens`                             |
| `/ext`          | `/extensions`                         |
| `/models`       | `/model`                              |
| `/presentation` | `/settings`, on the presentation row  |
| `/profile`      | `/settings`, on the profiles category |
| `/quit`         | `/exit`                               |

## Commands that come from your own files

Two families are generated rather than registered.

**A skill becomes a command.** An enabled skill named `release-notes` gives you
`/skill:release-notes`. Anything you type after the name is appended to the skill body. Turn the
family off with `/skills off`. See [Add a skill](../extend/add-a-skill.md).

**An MCP prompt becomes a command.** A connected server named `stub` with a prompt named `review`
gives you `/mcp:stub:review`. Arguments are whitespace-separated and positional, in the order the
server declares them. See [Connect an MCP server](../extend/connect-an-mcp-server.md).

## Three names that do not exist

The names `copy`, `hotkeys`, and `ultracode` are recorded as rejected in the command registry, so
typing any of them with a leading slash gets you an unknown-command warning. Their work belongs
elsewhere: `ctrl+x` copies the last message, each surface prints its own keys along its edge, and
orchestration mode is `/agents ultra`.

## Hide, disable, or rename a command

The active profile's `commands` block changes names, not code:

```json
{
  "commands": {
    "hidden": ["minimax"],
    "disabled": ["mysql"],
    "rename": { "checkpoint": "cp" },
    "alias": { "s": "settings" }
  }
}
```

A hidden command still runs when you type it. A disabled command refuses. A rename that collides
with a name already in use is skipped, and so is an alias whose target does not exist.

## If a command is not there

**The name is close but wrong.** SyPi catches the typo before it reaches the model:

```
unknown command /comapct - did you mean /compact?
```

**The extension is not installed.** Check the `Comes from` column above, then the
[Extension catalog](extension-catalog.md).

**The profile gates the extension out.** See
[A command or extension is missing](../fix/an-extension-or-command-is-missing.md).

## Next

- [A command or extension is missing](../fix/an-extension-or-command-is-missing.md): why an expected command is not registered
- [Extension catalog](extension-catalog.md): every extension and the commands it adds
- [Keyboard shortcuts](../session/keyboard-shortcuts.md): the keys that reach a surface without a command
