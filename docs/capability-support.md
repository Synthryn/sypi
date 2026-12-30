# What works

SyPi is in alpha. Status comes from the tests in the repository (`tests/` and `plugins/*/test/`),
which run against scripted providers and servers. They do not show that a particular vendor
account, server or terminal behaves the same way.

- **Works**: built and covered by tests, within the limits listed.
- **Partial**: usable, with a gap or a part that has not been tried against the real service.
- **Not supported**: there is no route for it.

## Providers and models

| Feature                  | Status  | Limits                                                                                                                                                                                                                     |
| ------------------------ | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API-key providers        | Works   | Responses, Messages, Generate Content, Bedrock Converse and Chat Completions adapters for the [provider catalogue](providers.md#the-catalogue). Not every provider, model or input type has been tried live.               |
| Subscription sign-ins    | Partial | ChatGPT, Anthropic, GitHub Copilot and others sign in, but are tested only against recorded protocol. A vendor may not permit third-party clients; see [providers](providers.md) and [route limits](provider-coverage.md). |
| Local models             | Partial | The [`local` route](private-provider-selection.md#capability-snapshot) is anonymous Chat Completions on a loopback address. Use a [custom endpoint](providers.md) for other hosts.                                         |
| Model and effort control | Works   | A setting a model does not take is rejected or left out. SyPi does not switch to an account or provider you did not configure.                                                                                             |

## Agent and context

| Feature                     | Status  | Limits                                                                                                                                                                                                                                            |
| --------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files, search and commands  | Works   | Edits and commands ask for approval according to your [permissions](permissions.md).                                                                                                                                                              |
| Command sandbox             | Partial | [`runtime.sandbox`](permissions.md) is off by default and needs `sandbox-exec` (macOS) or `bwrap` (Linux). It covers the `command` tool and plugins that declare `programs`. `plugins.sandbox`, on by default there, confines unofficial plugins. |
| MCP over stdio              | Partial | `initialize`, or `2026-07-28` with `input_required` for roots and forms when the server is marked so or refuses `initialize`.                                                                                                                     |
| MCP over HTTP(S)            | Partial | Bearer tokens and OAuth. OAuth is tested only against a scripted authorization server. See [MCP](mcp.md).                                                                                                                                         |
| Skills                      | Works   | Folders with a `SKILL.md`. A skill grants no tool permission.                                                                                                                                                                                     |
| Import from other tools     | Partial | Instructions, skills and MCP servers (imported disabled). Credentials, permissions and hooks are not imported. See [import settings](import-settings.md).                                                                                         |
| Editor server, headless use | Works   | See [ACP](acp.md) and [headless](headless.md). One ACP session runs at a time.                                                                                                                                                                    |

## Interface and platforms

| Feature                   | Status        | Limits                                                                                                                                                                                                                                      |
| ------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full, minimal, zen views  | Works         | Switch with `/ui`.                                                                                                                                                                                                                          |
| Themes                    | Works         | Built-in and your own; see [themes](themes.md).                                                                                                                                                                                             |
| macOS (arm64, x64)        | Partial       | The development platform. Automated CI does not run on macOS.                                                                                                                                                                               |
| Linux, glibc (x64, arm64) | Partial       | CI runs on x64. arm64 has less coverage.                                                                                                                                                                                                    |
| Windows                   | Not yet       | Planned. No package is released and both installers stop; use WSL2. CI tests parts of SyPi natively, but the terminal app cannot run until SyTUI ships a Windows binary, and the plugins that declare Windows are not usable until it does. |
| musl Linux                | Not supported | The installer refuses it.                                                                                                                                                                                                                   |
| Terminals, SSH, tmux      | Partial       | Not every terminal and multiplexer combination is tested; where graphics are unavailable, text cells are used. See [environment](environment.md).                                                                                           |

## Plugins

The [catalog](../catalog/packages.json) lists 74 official plugins. Each is installed separately, asks
for its own permissions, and is described in its `plugins/<name>/README.md`. Official plugins run
with your user's access; on macOS and Linux [`plugins.sandbox`](security.md#plugins-in-a-sandbox),
on by default, confines every other plugin. See [installation](plugin-installation.md).

| Area and plugins                                                                                                                                                    | Status  | Limits                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Planning and agents: `goal`, `plan`, `subagents`, `advisor`, `review`, `research`, `loop`, `autoresearch`, `heartbeat`, `scheduler`, `codemode`                     | Partial | `plan` is a request filter, not a sandbox. A provider error or rate limit does not trigger a `subagents` fallback in the default executor.      |
| Code and tests: `code-intelligence`, `debugger`, `test-runner`, `task-runner`, `coverage`, `auto-format`, `eval-kernel`, `notebook`, `dep-updates`, `security-scan` | Partial | TypeScript extract and inline refactors are unavailable. The debugger has Node and `debugpy` adapters only. The security scan matches patterns. |
| Git and history: `git`, `git-graph`, `merge-conflicts`, `checkpoints`, `code-tour`, `export`                                                                        | Works   | `checkpoints` covers files the agent edits or writes.                                                                                           |
| Hosted services: `github`, `gitlab`, `linear`, `jira`, `confluence`, `notion`, `slack`, `discord`, `otel`                                                           | Partial | Need your own account or token. Tested against scripted servers.                                                                                |
| Web and APIs: `browser`, `search-fetch`, `docs-lookup`, `web-preview`, `http-client`, `openapi`, `api-mock`                                                         | Partial | `browser` needs a local Chromium-family browser. Free public search engines are not guaranteed.                                                 |
| Infrastructure and data: `containers`, `kubernetes`, `terraform`, `cloud`, `ssh-hosts`, `database`, `db-migrations`, `port-manager`, `logs-search`                  | Partial | Use the command-line clients on your machine and their sign-ins.                                                                                |
| Context and files: `memory`, `reducer`, `skills-registry`, `reader-formats`, `vault`, `init`, `docs-gen`, `docs-preview`                                            | Works   | `reducer` shortens tool output and keeps the original; a summary can omit detail.                                                               |
| Guardrails and usage: `stream-rules`, `shell-hooks`, `custom-tools`, `secrets`, `cost-guard`, `usage-insights`                                                      | Partial | Rules and hooks are not a security boundary. `secrets` is off until enabled.                                                                    |
| Desktop and input: `notifications`, `keep-awake`, `panes`, `screenshot`, `computer`, `voice`, `spelling`, `prompt-suggest`                                          | Partial | Depend on programs on your machine. `computer` is macOS only. Linux speech engines are less tested than macOS.                                  |
