# Atlassian (Jira + Confluence)

`jardopi-atlassian` exposes Jira and Confluence as one `atlassian` tool (`op:` param)
over **Atlassian's hosted MCP server** (`https://mcp.atlassian.com/v1/mcp`,
streamable-http) — no MCP subprocess, no SDK, no npm deps.

- Jira: `jira_search` (JQL), `get_issue`, `create_issue`, `update_issue`, `transition`,
  `comment`.
- Confluence: `confluence_search` (CQL), `get_page`, `create_page`, `update_page`.

Every call passes the stored `cloudId` and returns compact summaries, never raw JSON.

## Auth — zero-config

Bare `/atlassian` auto-detects state:

- **Logged out** — it replicates the `mcp-remote` OAuth 2.1 client natively: RFC 8414
  discovery, RFC 7591 dynamic client registration (mints an ephemeral `client_id`
  itself — nothing to configure), browser PKCE login.
- **Logged in** — it shows status.

The minted token is audience-bound to the MCP resource (RFC 8707), which is why ops go
over MCP rather than the classic REST API — a classic REST token is invalid for this
flow. The `cloudId` comes from the MCP server's own resource-listing call, so **custom
domains** are supported without extra config.

Tokens + client identity live in `~/.pi/agent/jardopi/atlassian/tokens.json` (mode
`0600`), with rotation-safe refresh including one refresh+retry on a mid-session 401,
never logged. `/atlassian logout` clears them.

## Read-only by default

Login mints only read scopes. Write ops are hidden from the tool schema/dispatch and
also gated by the profile's `atlassian.readOnly` flag as defense in depth.

```
/atlassian            # login (if logged out) or show status
/atlassian --write    # step-up re-auth, adds write scopes
/atlassian logout      # clear stored tokens
```

The tool only registers once tokens exist. A profile can opt out entirely with
`"atlassian": false` (or `{ "enabled": false }`); by default it's enabled with
`readOnly: false` once you've logged in — set `"atlassian": { "readOnly": true }` on a
profile to force read-only regardless of the token's own scopes.

## Rollout note

The MCP tool names/argument shapes follow `github.com/atlassian/atlassian-mcp-server`.
Do a real login + `jira_search` before trusting write ops in a new environment.
