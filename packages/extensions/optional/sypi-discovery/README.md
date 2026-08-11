# @synthryn/sypi-discovery

Optional external harness discovery for SyPi. It scans other agent harnesses'
config dirs — claude, codex, gemini, opencode, cursor, windsurf, cline,
copilot (github), vscode, and a root `mcp.json` — and imports their skills,
MCP servers, markdown slash commands, and exec-format tools. SyPi-native
configuration always wins on name collisions, and project trust gates the
whole import: an untrusted or unknown project stays inactive unless you opt
in with `allow untrusted`.

What it does and does not load:

- **Skills**: each discovered skill root dir is fed to the core skills loader
  after the SyPi roots, so SyPi names always win.
- **MCP servers**: deduped external servers are fed to sypi-mcp; a server the
  active profile already defines stays profile-owned.
- **Commands**: discovered markdown slash-commands (including cline rules and
  copilot instructions) become `/name` commands that expand `$1..$N`,
  `$ARGUMENTS`, and `${N:-default}` and run the markdown as a prompt. A name a
  builtin or another extension already claims is skipped and reported in
  `/discovery`.
- **Tools**: exec-format scripts (`.sh`, `.bash`, `.py`, `.js` with shebang)
  become tools that shell out to the script. TS/JS module tools are counted
  and reported but not loaded in v1.
- **Hooks and extensions**: detected and counted in `/discovery` only; foreign
  hooks never execute and foreign extension packages never load.

One `/discovery` command reports status — active/inactive + reason, per-source
and per-kind counts, issues, skipped collisions, and the detected-but-not-
executed hooks/extensions — and provides quick toggles (`enable`, `disable`,
`allow`, `deny`, `rescan`). A Settings row under **integrations** (category
integrations → External harness discovery) toggles the master switch, the
allow-untrusted bypass, the four kind rows, and all ten source rows
(`both` / `project` / `user` / `off`).

Configuration lives in the profile `discovery` block; absent blocks default to
enabled with everything on and untrusted projects blocked. When discovery is
disabled no scanning happens at all — only the command and Settings rows stay
live so it can be re-enabled.

It needs no account, API key, token, password, network, or external binary;
installing it requires `npm`, disclosed in catalog consent.
