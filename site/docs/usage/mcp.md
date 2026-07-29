# MCP Servers

Pi has no native MCP support; `sypi-mcp` is sypi's generic client. It
connects to the servers listed under `profile.mcp` in the active profile and
surfaces them through one `mcp` tool: `op:list` names every connected
server's tools, `op:schema` fetches one tool's input schema on demand, and
`op:call` invokes it. Tool schemas never sit in the request prefix, and with
no server configured nothing registers at all — MCP off costs zero prefix
tokens. Selection is profile-gated: a server absent from the active profile,
`enabled: false`, or restricted by a `profiles: [...]` allowlist surfaces
nothing.

```text
/mcp   # reports active connections (with tool counts), inactive servers (with why:
       # disabled / gated to other profiles / malformed config), failed-to-start servers
       # with their error, or - if nothing is configured - the profile.mcp shape to add one
```

Servers connect on session start; switching profiles triggers a clean
reload. Both local (stdio) and remote (streamable-http) transports are
supported.
