# Use Jira and Confluence

Give the agent read access to your Jira issues and Confluence pages, and let it write when you step
the sign-in up.

Open Settings > Extensions and select `atlassian`.

`atlassian` is an optional extension. Nothing reaches Atlassian until you install it and sign in.

Install by name resolves to `@synthryn/sypi-atlassian` on npm (published as nightly
prereleases and at release). The path in your checkout installs the same package:

When working from a checkout, select the local
`./packages/extensions/optional/sypi-atlassian` source in Settings > Extensions.

## Sign in

```
/atlassian
```

The board opens with your sign-in state, the scopes you hold, the tools the server offers, and a
row that steps the sign-in up to write access.

Signing in runs an OAuth 2.1 browser flow with PKCE. SyPi registers a client with Atlassian at that
moment and mints its own `client_id`, so there is nothing to configure. SyPi never asks you for a
client id or a client secret.

The site id comes from the server's own resource listing, so a custom domain works without extra
configuration.

## Read-only until you ask for write

A sign-in mints read scopes alone. While the sign-in is read-only, the write operations are absent
from the tool schema the model sees, and dispatch rejects one that arrives anyway.

Step the sign-in up:

```
/atlassian login --write
```

`/atlassian --write` is a shorter form of the same step-up.

Sign out:

```
/atlassian logout
```

Two more fast paths work as arguments: `/atlassian status` and `/atlassian tools`.

Outside an interactive screen, bare `/atlassian` signs in when you are signed out and prints the
status when you are signed in.

## What the agent can do

The extension registers one tool named `atlassian` with an `op` argument. Every call returns a
compact summary rather than raw JSON.

| `op`                | Service    | What it does                     |
| ------------------- | ---------- | -------------------------------- |
| `jira_search`       | Jira       | runs a JQL query                 |
| `get_issue`         | Jira       | reads one issue by key           |
| `create_issue`      | Jira       | opens an issue                   |
| `update_issue`      | Jira       | changes an issue's fields        |
| `transition`        | Jira       | moves an issue to another status |
| `comment`           | Jira       | adds a comment                   |
| `confluence_search` | Confluence | runs a CQL query                 |
| `get_page`          | Confluence | reads one page                   |
| `create_page`       | Confluence | creates a page                   |
| `update_page`       | Confluence | replaces a page body             |

The first two Jira rows and the first two Confluence rows are the read operations. The other six are
writes.

Calls go over Atlassian's hosted MCP server at `https://mcp.atlassian.com/v1/mcp`. There is no MCP
subprocess, no SDK, and no npm dependency. The token SyPi mints is bound to that resource, which is
why the operations go over MCP rather than the classic REST API — a classic REST token is not valid
for this flow.

## Force read-only whatever the token holds

Set `atlassian.readOnly` in the active profile:

```json
{
  "atlassian": { "readOnly": true }
}
```

The write operations then stay out of the schema even when your sign-in carries write scopes.

Turn the extension off for one profile:

```json
{
  "atlassian": false
}
```

`{ "enabled": false }` does the same. With no `atlassian` block, the profile enables the tool with
`readOnly: false` once you have signed in. The tool registers only after tokens exist.

## Where the tokens live

```
~/.sypi/atlassian/tokens.json
```

The file is mode `0600`. SyPi refreshes the token rotation-safely — one refresh and one retry on a
401 mid-session — and never writes a token to a log. `/atlassian logout` clears the file.

## Next

- [Install an extension](install-an-extension.md) — the install command, and what it records
- [Connect an MCP server](connect-an-mcp-server.md) — the general route for a service that speaks MCP
- [Extension catalog](../reference/extension-catalog.md) — every extension and what it needs
