# Plugin bundles

A bundle is a folder you already have on disk that holds skills, saved prompts, hooks and MCP
servers. SyPi reads bundles from the folders in `pluginBundles.directories` (or `--plugin-dir`
for one run). A folder is a bundle when it has `.claude-plugin/plugin.json`; a folder with a
`marketplace.json` lists bundles in its subfolders, and both kinds appear together in the
Extensions tab of Settings under **Plugin bundles**.

## Nothing runs before you agree

Reading a folder only lists it. Every bundle starts **disabled**: its hooks do not run, its MCP
servers are not saved or started, and its skills and prompts are not offered. **Review and
enable** shows what the bundle holds: the names of its skills, commands and rules, each hook
command, each MCP server's command or address, the environment variables it sets for a server, and
anything skipped. A value that looks like a password or key is masked, and its line says so.
**Enable exactly this** then agrees to that content; while part of it was not on screen yet, the
button reads **Show rest** and pages on. Disabling removes the bundle's MCP servers again.

The agreement is stored in `pluginBundles.consent` with a fingerprint of everything the bundle
contributes. If a file of the bundle changes, it is disabled again with "changed since you enabled
it" until you review it again. The fingerprint covers every file in the bundle's folder, and a
link that leaves the folder makes the bundle unreadable.

## What an enabled bundle adds

- Skills: each `skills/<name>/SKILL.md` joins the `$` skill list.
- Prompts: the files in `commands/` and `rules/` become saved prompts (`/name`).
- Hooks: `SessionStart`, `UserPromptSubmit` and `Stop` entries of `hooks/hooks.json` run as shell
  commands in the workspace with a minimal environment, the event as JSON on stdin, a time limit
  and the command sandbox you chose (`runtime.sandbox`). A failing hook shows a warning and
  never stops the session or other hooks.
- MCP servers: `.mcp.json` servers are saved to the MCP settings (global scope) and shown in the
  MCP tab, where you can edit or remove them. At each start, servers whose bundle is not in a
  loaded folder, or is no longer enabled as it is now, are removed.

## Problems

A bundle that cannot be read (bad JSON, a path that leaves the bundle folder, too many entries) is
reported on its own line; the other bundles still load. A single skipped part (for example an
unknown hook event) is listed in that bundle's review.

## Limits

Only the three hook events above exist. Folders are read when the panel opens and when a setting
changes, not watched. `--plugin-dir` replaces the saved folder list for that run.
