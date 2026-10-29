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

| Product     | Home                                                             | Project                                                | Documentation                                                                                                                                                                                                |
| ----------- | ---------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code | `~/.claude/settings.json`, `~/.claude.json`                      | `.claude/settings.json`, `.claude/settings.local.json` | [Settings locations and account-state file](https://code.claude.com/docs/en/settings)                                                                                                                        |
| Codex       | `~/.codex/config.toml`                                           | `.codex/config.toml`                                   | [Configuration basics](https://developers.openai.com/codex/config-basic/)                                                                                                                                    |
| Pi          | `~/.pi/agent/settings.json`                                      | `.pi/settings.json`                                    | [Configuration](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/configuration.md), [settings](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/settings.md) |
| Oh-My-Pi    | `~/.omp/agent/config.yml`, `config.yaml`, legacy `settings.json` | `.omp/config.yml`, `.omp/settings.json`                | [Settings paths and legacy behavior](https://github.com/can1357/oh-my-pi/blob/main/docs/settings.md)                                                                                                         |
| OpenCode    | `~/.config/opencode/opencode.json`                               | `opencode.json`, `opencode.jsonc`, `.opencode`         | [Configuration locations and formats](https://opencode.ai/docs/config/)                                                                                                                                      |

Resource directories are reported without recursively scanning their contents.
For Pi, discovery targets the documented settings files inside its directories,
not the entire agent directory (which also contains credentials and sessions).
The `.opencode` resource directory is unsupported as a settings document.
Old SyPi discovery requires an owner-pinned legacy revision and location/format
inventory; none is available, so no legacy paths or translations are invented.

## Safety and supported translation

JSON, JSONC comments/trailing commas and YAML mappings are inert data. Reads are
capped at 1 MiB per file. YAML rejects collection-valued mapping keys, aliases,
custom tags, more than one document and nesting beyond 32 levels; parser warnings
never echo source values. Symbolic source files and linked standard-path parent
directories are not followed. Selected candidates are checked again when opened
for preview, including root containment and the opened file's identity. These
checks are path-based: a process running as the same user that swaps directories
during the preview could still point it at another file that user can already
read. The preview is shown only to that user and remains scrubbed.

Codex TOML files are discovered but **unsupported**: there is no approved TOML
parser in the existing runtime dependency set. Discovery does not execute a
helper or add a dependency, and never treats TOML as instruction text. A parser
requires the repository dependency-policy review before translation can be added.

All supported documents feed the existing neutral preview: instruction text and
disabled MCP definitions can be copied independently; model/provider values,
permissions, hooks and agents are review-only proposals. Product-specific keys
without a neutral mapping remain unsupported (including model roles and default
model/provider keys). Permissions never become grants, and hooks never run.
Credentials are scrubbed, not copied; use Provider login separately. Review all
unsupported fields before confirming. Importing does not authenticate, switch
accounts, enable plugins, or write back to the original setup.
