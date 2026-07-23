# MCP Servers

Pi has no native MCP support; `jardopi-mcp` is jardopi's generic client. It
connects to the servers listed under `profile.mcp` in the active profile and
surfaces each server's tools as `<server>__<tool>`. Selection is
profile-gated: a server absent from the active profile, `enabled: false`, or
restricted by a `profiles: [...]` allowlist surfaces nothing.

```text
/mcp   # reports active connections (with tool counts), inactive servers (with why:
       # disabled / gated to other profiles / malformed config), failed-to-start servers
       # with their error, or - if nothing is configured - the profile.mcp shape to add one
```

Servers connect on session start; switching profiles triggers a clean
reload. Both local (stdio) and remote (streamable-http) transports are
supported.
