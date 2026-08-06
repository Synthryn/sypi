# sypi-mcp

One generic MCP (Model Context Protocol) client for SyPi, which has no native
MCP support. It connects to the MCP servers listed in the **active profile**
(`profile.mcp` in `sypi/profiles/*.json`).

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

Tool schemas therefore load **lazily**. They ride in `op:schema` tool results,
never in the request prefix, so the standing prefix cost is one constant-size
tool definition no matter how many servers or tools are connected. A profile
with no spawnable server registers nothing at all: MCP off costs measurably
zero prefix tokens. The test suite asserts both properties with the calibrated
token estimator.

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

The client is built over an injectable transport seam, so the whole flow —
handshake, tool listing, routed calls — is tested against an in-memory fake
server with no subprocess. Two production transports exist, both the SDK's:

- `spawnStdioTransport` runs a local server over stdio. `spawn-env.ts` scopes
  the child's environment and its stderr is discarded, so an arbitrary server
  cannot write over the TUI.
- `createHttpTransport` is the streamable-http transport: POST plus the
  standalone SSE stream, session id, resumption, and reconnection. It is
  wrapped so the bearer resolves fresh for every request rather than freezing
  into static headers at construction. That is what makes a rotated token, and
  the audience check below, work at all.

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

Add and remove servers from the board instead of hand-editing JSON:

- **`a`** opens an add form — name, then transport `stdio` or `http`, then
  command or url. It writes the entry into the active profile's `mcp` map,
  preserving every other field, and connects the new server live.
- **`d`** removes the hovered server after a confirm. Its tools vanish from
  `op:list` and `op:call` immediately. Only the single `mcp` tool lingers until
  a `/reload`, because SyPi exposes no unregister seam.

An empty board goes straight to the add form rather than dead-ending. Both the
stdio (`command`/`args`) and streamable-http (`url`) transports are connectable
from the config the form writes.

## Oversized results

A `tools/call` result is inlined verbatim, however large. Bounding an oversized
result belongs to the host, which hard-truncates the text and spills the true
original to a recovery file. The elision note names its path:
`[sypi: <n> bytes elided; full output: <path>]`.

An earlier "resource_link diet" condensed here as well, writing into a
since-removed `unfold` store. It was retired with the `unfold` tool: condensing
on this surface would only condense a condensation, and the spill file is a
better recovery path than a restore marker.

## outputSchema validation

When a server declares an `outputSchema` and returns `structuredContent`, the
content is Typebox-checked against it. The check is warn-only: a drift surfaces
one notice and the result still passes through untouched, because a
slightly-misconfigured but working server should never have its result
rejected.

## RFC 8707 audience binding

A bearer minted for one MCP server must never be replayed at another. That is
the confused-deputy defense.

The host owns the OAuth grant, so this extension does not mint or re-audience
tokens. It enforces the client-side half of RFC 8707: an audience-bound token
is presented over the streamable-http transport only to the resource it was
issued for, canonicalized per RFC 8707 section 2, and withheld from any other.
A token issued for server A is refused by server B.

The token's bound audience is compared against the server's `resource`, which
defaults to the request `url` when unset. That comparison is path-preserving.
If you wire the HTTP transport with a bound token, set `resource` to the
token's actual audience — usually the bare origin (`https://host`) rather than
the path-bearing endpoint (`https://host/mcp`). An origin-audienced token
checked against a path-bearing `url` is withheld, which is a 401 and never a
leak.

The strict default is intentional and errs toward withholding. This path is
dormant today, because production connects MCP over stdio.
