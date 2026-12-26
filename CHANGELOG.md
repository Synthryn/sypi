# Changelog

All notable changes to SyPi are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/),
and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Security

- Approvals, tool rows, review and MCP questions write out hidden characters as ⟨U+...⟩ and count
  long runs of spaces. Invisible characters in tool output, files and pasted text are marked, and the
  model is told about them.
- A masked value shows its length, a value that runs a command is not masked, and a request with a
  masked or cut part must be opened with "Show all" before it can be allowed.

## [0.1.0-alpha.1](https://github.com/Synthryn/sypi/releases/tag/v0.1.0-alpha.1) - 2026-12-23

Initial public release.

SyPi is a terminal coding agent with chat, rendered Markdown, diffs, tool cards, a command palette
and a settings page, drawn by the SyTUI engine. It is published as `@synthryn/sypi`, and plugins are
built with `@synthryn/sypi-plugin-sdk`. SyPi is in alpha; its permission prompts are not an OS
sandbox. See the [documentation](https://synthryn.com/sypi/docs/).
