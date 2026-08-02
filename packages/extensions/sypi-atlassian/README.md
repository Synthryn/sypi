# sypi-atlassian

`@synthryn/sypi-atlassian` provides one optional `atlassian` tool for Jira and
Confluence through Atlassian's hosted MCP endpoint. It has no MCP subprocess or
vendor SDK. The package owns its bounded streamable-HTTP requester and imports
only the public SyPi extension API.

Bare `/atlassian` opens the centered account board. Logged-out sessions perform
RFC 8414 discovery, RFC 7591 dynamic client registration, and host-owned PKCE
authorization. No user-created client ID or client secret is accepted. Login is
read-only by default; `/atlassian --write` explicitly requests the additional
write scopes. The profile block `{ "atlassian": { "enabled": false } }` hides
the tool, while `{ "atlassian": { "readOnly": true } }` enforces read-only
schema and dispatch behavior.

The authorization and refresh exchanges run through `ctx.oauth`, including the
RFC 8707 resource binding and a 30-second deadline. The package sees only the
returned token material and scoped credential operations; it cannot import the
host's OAuth, keyring, profile, or state internals. Tokens and the ephemeral DCR
client identity are written atomically to `~/.sypi/atlassian/tokens.json` with
mode `0600`, preserving headless and SSH use. `/atlassian logout` removes them.

An older self-registered 3LO path is withdrawn. Every command invocation removes
its former config file, best-effort keyring entry, and unrefreshable legacy token
file before continuing. No credential or token is logged or rendered.

Tool output is compact and capped before it reaches the model. Search results
are limited to 25 rows, long fields are clipped, and `MAX_RESULT_CHARS` is the
final ceiling. The shared tool-card renderer keeps the full bounded body behind
`ctrl+o`.

The test suite is fully offline and covers discovery, DCR, PKCE, token exchange,
site selection, all Jira and Confluence operations, SSE replies, session IDs,
refresh-on-401, write step-up, timeout handling, output bounds, settings, board
behavior, packed artifacts, and root-carrier removal. The hosted MCP tool names
and arguments still require a live Atlassian pilot before release writes are
enabled by default.
