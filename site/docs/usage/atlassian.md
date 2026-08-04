# Atlassian (Jira + Confluence)

`sypi-atlassian` exposes Jira and Confluence as one `atlassian` tool
(`op:` param) over Atlassian's hosted MCP server
(`https://mcp.atlassian.com/v1/mcp`, streamable-http) — no MCP subprocess, no
SDK, no npm deps. Every call passes the stored `cloudId` and returns compact
summaries, never raw JSON.

Install this optional package first with `/extensions install atlassian`. Its
`/atlassian` command is available after the package reloads.

- Jira: `jira_search` (JQL), `get_issue`, `create_issue`, `update_issue`,
  `transition`, `comment`.
- Confluence: `confluence_search` (CQL), `get_page`, `create_page`,
  `update_page`.

## Auth — zero-config

```text
/atlassian            # login (if logged out) or show status
/atlassian --write    # step-up re-auth, adds write scopes
/atlassian logout     # clear stored tokens
```

Bare `/atlassian` auto-detects state: logged out, it runs a native OAuth 2.1
browser PKCE login with dynamic client registration — it mints an ephemeral
`client_id` itself, so there's nothing to configure; logged in, it shows
status. The minted token is audience-bound to the MCP resource, which is why
ops go over MCP rather than the classic REST API (a classic REST token is
invalid for this flow). The `cloudId` comes from the MCP server's own
resource-listing call, so custom domains work without extra config.

Dynamic registration is the only login there is: SyPi never asks you for a
client id or a client secret. An earlier build accepted a self-registered app
from `~/.sypi/atlassian/config.json`; that path is gone, and
`/atlassian` now deletes anything it left behind — the config file, the client
secret it had migrated into the OS keyring, and the tokens it minted. If it
removes those tokens, log in again.

Tokens and client identity live in
`~/.sypi/atlassian/tokens.json` (mode `0600`), refreshed
rotation-safely (one refresh + retry on a mid-session 401), never logged.
`/atlassian logout` clears them.

## Read-only by default

Login mints only read scopes. Write ops are hidden from the tool
schema/dispatch and also gated by the profile's `atlassian.readOnly` flag as
defense in depth. Run `/atlassian --write` for a step-up re-auth that adds
write scopes.

The tool only registers once tokens exist. A profile can opt out entirely
with `"atlassian": false` (or `{ "enabled": false }`); by default it's
enabled with `readOnly: false` once you've logged in. Set
`"atlassian": { "readOnly": true }` on a profile to force read-only
regardless of the token's own scopes.
