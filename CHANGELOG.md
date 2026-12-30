# Changelog

All notable changes to SyPi are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/),
and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Security

- Approvals, tool rows, review and MCP questions write out hidden characters as ⟨U+...⟩ and count
  long runs of spaces. Invisible characters in tool output, files and pasted text are marked, and the
  model is told about them.
- A masked value shows its length, a value that runs a command is not masked, and a request with a
  masked or cut part must be opened with "Show all" before it can be allowed. A request of any tool
  that is taller than its card can be allowed only once its end was on screen.

### Changed

- `sypi --screen-reader`: a conversation in plain lines, with approvals and questions as numbered
  choices.
- Built-in diagrams draw accented, Greek and Cyrillic labels, and a long left-to-right flow wraps into
  rows instead of being refused as too large.
- Workspace search can be limited to one folder, and a search cut short by its file or byte limit
  says where to continue from. Folders and skipped files no longer count against the file limit,
  and a binary file is left after its first 8 KiB.
- A long session answers faster: the runtime no longer reads every earlier reply again, several
  times, on each turn.

## [0.1.0-alpha.1](https://github.com/Synthryn/sypi/releases/tag/v0.1.0-alpha.1) - 2026-12-23

Initial public release.

SyPi is a terminal coding agent with chat, rendered Markdown, diffs, tool cards, a command palette
and a settings page, drawn by the SyTUI engine. It is published as `@synthryn/sypi`, and plugins are
built with `@synthryn/sypi-plugin-sdk`. SyPi is in alpha; its permission prompts are not an OS
sandbox. See the [documentation](https://synthryn.com/sypi/docs/).
