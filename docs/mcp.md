# MCP servers

**MCP servers** (`mcp.open`, also the MCP tab of Settings) manages the servers a profile may use. This page covers what the
form and the cards show; [extensions](extensions.md#mcp) describes the runtime side (OAuth, instructions, consent).

## Request headers

A remote server can receive extra request headers (a team or API-key header). In the form, **Request headers** lists each
name with `value set` or `no value yet`. Type a name and a value and press **Add header**. The value field shows the
`mcp.maskGlyph` character (a bullet by default) in place of every character, the value is sent to the runtime only when you
save, and a stored value is never shown again: leave it alone to keep it, **Remove header** to drop it. Header names are
case-insensitive, and names the transport owns (`Authorization`, `Host`, `Cookie`, `Content-*`, `Mcp-*`) are refused by the
runtime. A value is plain printable characters, up to 8192, with no spaces at either end (a pasted token with a
trailing space is refused before anything is saved). A server's card shows the names with their set state.

## Enabling a server

The card of a server that is off shows its whole command or address, and the names of its
environment variables or request headers with their set state. **Enable** works once all of that
was on screen; until then the button reads **Show rest** and pages on. Arguments with spaces are
quoted, and characters that cannot be seen are written out as their code.

## Timeout

**Timeout in seconds** in the form (1 to 600) replaces `mcp.connectTimeoutSeconds` for that server from its next connection.
Empty removes it. The card shows `timeout N s` for a server with its own limit.

## Tools the model may use

After **Test connection** lists a server's tools, the form shows each as a button, `name: shown` or `name: hidden`. Press one
to flip it. The choice is saved as the server's tool filter: hiding a tool adds it to `exclude`; when the server already has an
`include` list, hiding the last included tool excludes every listed tool instead of lifting the filter. Tools the filter
names that the server no longer offers are kept. A filter hides tools; it grants nothing. The card shows `Hidden from the
model: ...` for what the filter keeps back.

## From project file

With `mcp.readProjectFile` set to `ask` or `on`, the MCP page lists the servers the workspace's `.mcp.json` names under
**From project file**. Reading the list never runs or saves anything (except that `on` saves new ones turned off). Each entry
shows:

- its state: `not approved yet` (pending), `approved`, `changed since you approved it` (a saved server of that name has another
  command or address) or `cannot be used`, with the reason;
- the command as the file wrote it, arguments with spaces quoted, and the absolute program that would run (a bare name is looked up on the runtime's PATH),
  or the address of a remote server;
- the names of environment variables and headers the file gave values for: the values are ignored, never taken;
- a short digest of the exact command or address.

**Approve** saves the server turned off, once all of the entry was on screen (until then the button
reads **Show rest** and pages on). The approval is bound to the digest on screen: if the file changed after you looked,
the runtime refuses it, the list reloads, and you read and approve the new command with its own digest. With
`mcp.readProjectFile` off the page says so instead of listing.

## Settings

Tab MCP, group **MCP servers**: `mcp.maskGlyph`, `mcp.confirmRemove`, `mcp.maxTools`, `mcp.newScope`, plus the wording of
every label on this page, and `mcp.renderMarkdownResults` (on): a server's plain-text tool result is drawn as Markdown in its card; a JSON result stays formatted JSON. Group **Connection**: `mcp.connectTimeoutSeconds`, `mcp.sessionMinutes`. Group **Sign-in**:
`mcp.signInPollMs`, `mcp.showScopes`. Group **Server access**:

| Setting                      | Values           | Effect                                                                                                                                                               |
| ---------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mcp.injectInstructions`     | on / off         | Add the usage notes a server sends about itself to the model's instructions (untrusted).                                                                             |
| `mcp.roots`                  | off / ask / on   | Whether a server may learn which workspace folders you work in.                                                                                                      |
| `mcp.readProjectFile`        | off / ask / on   | Whether the workspace's `.mcp.json` lists servers; each exact command needs your approval.                                                                           |
| `mcp.elicitation`            | on / off         | Whether a connected server may ask you for input; each question names the server.                                                                                    |
| `mcp.elicitationSeconds`     | 10 to 600        | Seconds a question waits before it counts as dismissed.                                                                                                              |
| `mcp.idleStopMinutes`        | 0 to 1440 (5)    | Stop a connected server unused this long; the next message starts it again. 0 never stops one; a running call or message keeps it.                                   |
| `mcp.notifications`          | on / off         | Act on a current-protocol server's tools / prompts / resources changed notices (tools are read again, the rest is withdrawn until refreshed). Off: not listened for. |
| `mcp.notificationDebounceMs` | 0 to 10000 (500) | A burst of notices within this window is acted on once. 0 acts on each.                                                                                              |
| `mcp.shared`                 | on / off (on)    | One server process per identical profile, workspace, configuration and credentials, used by every window and client of the runtime.                                  |
| `mcp.namespaceThreshold`     | 0 to 500 (0)     | A server with more tools than this reaches the model as one tool (see below). 0 shows every tool separately.                                                         |

A stdio server process has no lifetime limit; only `mcp.idleStopMinutes` stops an unused one. Disabling or changing a
server stops it at once, and so does revoking a command grant.

### Big servers as one tool

With `mcp.namespaceThreshold` above 0, a server that offers more tools than that is shown to the model as a single tool named
after the server. The model calls it with `action`: `list` (every tool name with a one-line summary), `describe` with `tool`
(that tool's input schema) or `call` with `tool` and `arguments`. A call is checked and approved exactly as if the model had
called the underlying tool: each tool asks on its own name and arguments, and a grant for one covers only that one. Servers
under the limit, and servers using tool discovery, are left as they are. It is off by default because the model must list
before it can call, which costs a step; turn it on for servers whose tool list would crowd the context. Read when a message
is sent.

When a connected server's instructions change or are withdrawn (`mcp.injectInstructions` on), the next message gets one
short notice naming only those servers, marked server-controlled and unverified. Nothing is added when nothing changed.
