# sypi-mcp

One generic MCP (Model Context Protocol) client for SyPi. It connects to the
MCP servers listed in the **active profile** (`profile.mcp` in
`sypi/profiles/*.json`).

Native rebuilds such as `sypi-codegraph` are first-party tools and do **not**
go through MCP. This client is only for genuinely external servers.

## The one tool

Every server is surfaced through one model-facing `mcp` tool with a
discriminated `op`:

| `op`        | takes                      | does                                                         |
| ----------- | -------------------------- | ------------------------------------------------------------ |
| `list`      | -                          | surveys each connected server's tools: name plus a summary   |
| `schema`    | `server`, `tool`           | returns one tool's full description and input JSON schema    |
| `call`      | `server`, `tool`, `params` | routes to that server's `tools/call` and returns its content |
| `resources` | `server`                   | lists that server's resources                                |
| `read`      | `server`, `uri`            | reads one resource                                           |

Tool schemas load **lazily** in `op:schema` results. They are absent from the
request prefix, so the standing prefix cost is one constant-size tool
definition regardless of the number of connected servers or tools. A profile
with no spawnable server registers nothing. MCP off therefore adds zero prefix
tokens. The test suite checks both properties with the calibrated estimator.

A connected server's MCP prompts register separately, as
`mcp:<server>:<prompt>` slash commands. SyPi exposes no unregister seam, so
each name registers at most once and its handler re-reads the live connection.
A prompt whose server is gone reports that instead of calling a dead client.

## The protocol

The client is the official `@modelcontextprotocol/sdk` client, the same package
SyPi's own `mcp-serve` server speaks. JSON-RPC framing, the `initialize`
handshake, cancellation, per-request timeouts, and connection-closed semantics
are upstream's.

It advertises the SDK's latest protocol revision and negotiates down, accepting
every revision the SDK supports: today `2025-11-25`, `2025-06-18`, `2025-03-26`,
`2024-11-05`, and `2024-10-07`. Both a brand-new server and a
three-revisions-old one connect.

Results are read with the SDK's permissive result schema and narrowed locally,
rather than through its per-method schemas. A server that ships one malformed
tool entry loses that entry, not the whole connection. A tool that declares an
`outputSchema` but returns no `structuredContent` still answers, where the
SDK's own `callTool` rejects it. The leniency is deliberate policy: a
slightly-off-spec but working server should stay usable.

## Which servers connect

Server selection is profile-gated. A server surfaces nothing when it is absent
from the active profile, marked `enabled: false`, or restricted by a
`profiles: [...]` allowlist — jira on `work` only, for example.

Servers connect on `session_start`. A profile switch cannot hot-swap them,
because tools cannot be unregistered at runtime, so `/profile` performs a clean
`ctx.reload()` after every switch. The reload's `session_shutdown` closes the
old connections and the fresh `session_start` connects the new profile's
servers.

## Transports

The client uses an injectable transport seam. Tests cover the handshake, tool
listing, and routed calls against an in-memory fake server without a
subprocess. Two production transports are provided by the SDK:

- `spawnStdioTransport` runs a local server over stdio. `spawn-env.ts` scopes
  the child environment and discards stderr. An arbitrary server cannot write
  over the TUI.
- `createHttpTransport` is the streamable-http transport. It supports POST, the
  standalone SSE stream, session ids, resumption, and reconnection. The
  wrapper resolves the bearer for each request. Rotated tokens and the
  audience check therefore remain effective.

A failed HTTP request surfaces as `MCP HTTP <status>` on the `/mcp` board and
in `op:list`. The transport hardcodes no particular server.

## When a server fails

A server that fails to start or handshake is logged through `ctx.ui.notify` and
skipped. It never crashes the extension or its siblings. A failure _after_ a
successful handshake closes the client too, so a stdio server's child is reaped
instead of outliving the failure for the rest of the session.

Each list call is gated on the capability the server declared. A resources-only
or prompts-only server connects and registers what it does support, rather than
losing the whole connection to a `tools/list` it never claimed to answer.

A server that dies mid-session is retired the moment its transport closes. The
connection moves to failed and its tools leave `op:list` right then, so the
model stops being offered tools that cannot run and the user is told without
reconnecting from the board.

## The `/mcp` board

`/mcp` is a Convention-A board reporting the full picture, so an empty or
inactive state is self-explanatory rather than reading as broken:

- **active** connections, with tool counts.
- **inactive** servers, with the reason they surfaced nothing: `disabled`,
  `gated` to other profiles, or `malformed` config.
- **failed-to-start** servers, with their spawn or handshake error.

Add and remove servers from the board:

- **`a`** opens an add form for the name, transport (`stdio` or `http`), and
  command or URL. It writes the entry to the active profile's `mcp` map,
  preserves every other field, and connects the server.
- **`d`** removes the hovered server after confirmation. Its tools leave
  `op:list` and `op:call` immediately. The single `mcp` tool remains until
  `/reload` because SyPi exposes no unregister seam.

An empty board goes straight to the add form rather than dead-ending. Both the
stdio (`command`/`args`) and streamable-http (`url`) transports are connectable
from the config the form writes.

## Oversized results

A `tools/call` result is inlined verbatim at any size. The host bounds an
oversized result by truncating the text and writing the original to a recovery
file. The elision note names its path:
`[sypi: <n> bytes elided; full output: <path>]`.

An earlier "resource_link diet" condensed here as well, writing into a
since-removed `unfold` store. It was retired with the `unfold` tool: condensing
on this surface would only condense a condensation, and the spill file is a
better recovery path than a restore marker.

## outputSchema validation

When a server declares an `outputSchema` and returns `structuredContent`, the
content is checked against it with Typebox. The check only warns. A mismatch
surfaces one notice and the result passes through unchanged.

## RFC 8707 audience binding

A bearer minted for one MCP server must never be replayed at another. That is
the confused-deputy defense.

The host owns the OAuth grant, so this extension does not mint or re-audience
tokens. It enforces the client-side half of RFC 8707. An audience-bound token
is presented over streamable HTTP only to its issued resource, canonicalized
per RFC 8707 section 2. A token issued for server A is refused by server B.

The token's bound audience is compared with the server's `resource`. When
`resource` is unset, it defaults to the request `url`. The comparison preserves
the path. For a bound token, set `resource` to the token's actual audience,
usually the bare origin (`https://host`) rather than
`https://host/mcp`. A token for the origin is withheld when checked against the
path-bearing URL. The request returns 401 and the token is not sent.

The strict default is intentional and errs toward withholding. This path is
dormant today, because production connects MCP over stdio.
