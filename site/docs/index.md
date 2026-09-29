# SyPi

SyPi is a coding agent that runs in your terminal. It reads a project, changes files, and runs
commands — with your approval where you want it.

## Start here

```bash
git clone https://github.com/Synthryn/sypi.git
cd sypi
npm ci
npm run build
npm start
```

A [release is published](releases.md): binaries for the five supported platforms, the `@synthryn`
npm packages, and a Homebrew formula in this repository.
[Install SyPi](start/install.md) covers the release and source paths, and what the first start writes
to disk.

## The four things people come here for

- **[Connect a model provider](start/connect-a-model.md)** — 38 providers, how each one signs in, and where SyPi writes the credential.
- **[Approve or deny a tool call](session/approve-or-deny-a-tool-call.md)** — what the prompt asks, what each answer saves, and what the safety floor refuses whatever you answer.
- **[Switch profiles](configure/switch-profiles.md)** — one named set of working defaults per kind of work: the model, the permission ruleset, the effort level, and much else.
- **[Check what is broken](fix/run-the-health-check.md)** — one read-only command that names what is failing quietly.

## Find your way around

| Section                                                | What is in it                                                                 |
| ------------------------------------------------------ | ----------------------------------------------------------------------------- |
| [Get started](start/install.md)                        | install, first session, sign in, update                                       |
| [In a session](session/approve-or-deny-a-tool-call.md) | approvals, keys, the statusline, the model, sessions, compaction              |
| [Configure](configure/switch-profiles.md)              | profiles, settings, permission rules, the theme, keybindings                  |
| [Extend](extend/install-an-extension.md)               | extensions, skills, MCP servers, subagents, memory                            |
| [Build your own](build/write-an-extension.md)          | write an extension, a skill, or a subagent                                    |
| [Fix a problem](fix/sypi-will-not-start.md)            | a start that fails, a model that will not answer, a terminal that looks wrong |
| [Reference](reference/slash-commands.md)               | commands, profile fields, settings fields, keybinding actions, the catalog    |

## What SyPi does not do

The approval system decides which tool calls the agent may make. It is not a sandbox. Extensions,
MCP servers, and skills run with your user privileges, and no approval prompt sees them. Read
[Security](about/security.md) before you install code you did not write.
