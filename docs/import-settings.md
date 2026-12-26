# Discover settings for import

In onboarding, choose **Discover import candidates**, then Tab to a candidate and
press Enter, or click it. Discovery reads only standard files under the local
home and current project directory. It does not walk ancestor projects, merge
layers, execute hooks, load plugins, resolve remote schemas, or change sources.
Select each source separately. Review the existing mapped/unsupported/secret
preview before **Confirm import**; Cancel leaves everything unimported.

Portable import previews explain every transfer warning in plain language,
including bindings, Skills, dependencies and permissions that need separate review.
In Profiles, **Portable export preview** first shows all transfer warnings.
Choose **Review export document** with Enter or a click to reveal the portable JSON.
Instructions containing a known secret or private path are omitted as a whole;
the warning explains that the exported instruction text is empty. Private sidebar
layout is also omitted. Review these notices before saving or sharing the JSON.

Candidates show the product, detected serialization/object shape, version
certainty, path and status. Unversioned settings are labeled **shape only**, not
claimed to match a particular release. Explicit versions are currently unknown
and cannot be translated. Malformed, linked and unsupported sources remain
visible but cannot be imported. Unknown fields are reported, not guessed.

## Standard paths

Paths were checked against the linked public documentation on 2026-10-29.
`~` means the selected local home; project paths are relative to the current
project root. Environment overrides and named external profiles are not scanned.

| Product     | Home                                        | Project                                                | Documentation                                                                         |
| ----------- | ------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/settings.json`, `~/.claude.json` | `.claude/settings.json`, `.claude/settings.local.json` | [Settings locations and account-state file](https://code.claude.com/docs/en/settings) |
| Codex       | `~/.codex/config.toml`                      | `.codex/config.toml`                                   | [Configuration basics](https://developers.openai.com/codex/config-basic/)             |
| OpenCode    | `~/.config/opencode/opencode.json`          | `opencode.json`, `opencode.jsonc`, `.opencode`         | [Configuration locations and formats](https://opencode.ai/docs/config/)               |

Resource directories are reported without recursively scanning their contents.
Resource directories report only the documented settings files inside them, not the whole
agent directory (which also contains credentials and sessions).
The `.opencode` resource directory is unsupported as a settings document.
Codex `config.toml` settings other than its MCP servers are not imported; its MCP servers are read by **Find other tools** below.
Settings from older SyPi versions are not discovered or translated.

## Find other tools

In Profiles press `o` (or choose **Find other tools**) to scan the fixed paths below
for MCP servers, instructions, rules and skills that other tools left under the
home and the current project. The sheet lists what each tool has, with one
checkbox per item and a preview of the lines a copy would add; the highlighted
item's unsupported fields and credential names are shown under it. Nothing is
checked at first. Space checks an item, Enter creates a new profile from the
checked ones, Esc imports nothing. Items that cannot be imported (a secret-like
text, a private path, bad skill metadata, a command that cannot be found, a
linked path) stay listed with the reason and cannot be checked.

A server whose command is a bare name (`npx`, `uvx`, `node`, `python`) is looked up on
the PATH of the process that opens the sheet. The preview shows the lookup
(`npx -> /opt/homebrew/bin/npx`) and the server is stored with the resolved absolute
path, disabled. A name found nowhere on that PATH stays listed as blocked; a relative
path such as `./run.sh` is never resolved.

Importing never runs anything: MCP servers arrive disabled, instructions become
independent text copies, credentials are named and never carried, and from
Profiles the running profile stays the same until you choose **Use** (onboarding
makes the imported profile active).

A skill is imported as a skill: its `SKILL.md` alone is copied to
`~/.sypi/skills/<name>/`, where `$name` finds it, and nothing reads it until you
do. A skill you already have under that name is never replaced, and scripts,
assets and tool permissions are left behind.

| Tool           | Servers (home / project)                                                                                     | Instructions, rules and skills                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| VS Code        | user `settings.json` and `mcp.json` (`mcp.servers`, `servers`) / `.vscode/mcp.json`, `.vscode/settings.json` |                                                                                                                  |
| Cursor         | `~/.cursor/mcp.json` / `.cursor/mcp.json`                                                                    | `.cursorrules`, `.cursor/rules/*.md,*.mdc`                                                                       |
| Windsurf       | `~/.codeium/windsurf/mcp_config.json`                                                                        | `.windsurfrules`, `.windsurf/rules/*.md`, `~/.codeium/windsurf/memories/global_rules.md`                         |
| Claude Code    | `~/.claude.json` / `.mcp.json`                                                                               | `CLAUDE.md`, `~/.claude/CLAUDE.md`, `.claude/skills/*/SKILL.md`, `~/.claude/skills/*/SKILL.md`                   |
| Claude Desktop | `claude_desktop_config.json` under `~/Library/Application Support/Claude` or `~/.config/Claude`              |                                                                                                                  |
| Gemini CLI     | `~/.gemini/settings.json` / `.gemini/settings.json`                                                          | `GEMINI.md`, `~/.gemini/GEMINI.md`                                                                               |
| OpenCode       | `~/.config/opencode/opencode.json` / `opencode.json`, `opencode.jsonc` (`mcp`)                               | `AGENTS.md`, `~/.config/opencode/AGENTS.md`, `.opencode/skill/*/SKILL.md`, `~/.config/opencode/skill/*/SKILL.md` |
| Codex CLI      | `~/.codex/config.toml` / `.codex/config.toml` (`mcp_servers`)                                                | `AGENTS.md`, `~/.codex/AGENTS.md`                                                                                |
| GitHub Copilot |                                                                                                              | `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`                                      |

Labels, marks and the preview length are settings under Profiles, Import sheet.

To read these rule files live instead of importing a copy, see [rule-files.md](rule-files.md).

## Safety and supported translation

JSON, JSONC comments/trailing commas and YAML mappings are inert data. Reads are
capped at 1 MiB per file. YAML rejects collection-valued mapping keys, aliases,
custom tags, more than one document and nesting beyond 32 levels; parser warnings
never echo source values. Symbolic source files and linked standard-path parent
directories are not followed. Selected files are checked again when opened
for preview, including root containment and the opened file's identity. These
checks are path-based: a process running as the same user that swaps directories
during the preview could still point it at another file that user can already
read. The preview is shown only to that user and remains scrubbed.

All supported documents feed the existing neutral preview: instruction text and
disabled MCP definitions can be copied independently; model/provider values,
permissions, hooks and agents are review-only proposals. Product-specific keys
without a neutral mapping remain unsupported (including model roles and default
model/provider keys). Permissions never become grants, and hooks never run.
Credentials are scrubbed, not copied; use Provider login separately. Review all
unsupported fields before confirming. Importing does not authenticate, switch
accounts, enable plugins, or write back to the original setup.
