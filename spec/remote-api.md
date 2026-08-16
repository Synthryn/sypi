# SyPi Remote API

Status: provisional.

Protocol version: `0.2`.

This document defines the authenticated HTTP and Server-Sent Events contract
used by the optional `@synthryn/sypi-remote` package and its official PWA.
Paths are application-relative: a local host serves them at `/`, and a private
Tailscale Serve host serves them below `/sypi/`.

## 1. Boundary and authentication

The HTTP server binds only to `127.0.0.1`. `local` exposure leaves it local.
`tailnet` exposure may publish the same loopback port through the private
Tailscale Serve path `/sypi`; it never uses Tailscale Funnel or a public-network
mode. An existing `/sypi` Serve handler owned by another service is a collision
and is not replaced.

Static PWA `GET` assets and `POST /api/pair` do not require a device signature.
Every other API request requires these headers:

- `x-sypi-device`: the paired device id
- `x-sypi-timestamp`: a decimal Unix timestamp in milliseconds
- `x-sypi-nonce`: a 12-128 character base64url nonce
- `x-sypi-signature`: a base64url ECDSA P-256 / SHA-256 signature

The signed UTF-8 message is five newline-separated fields:

```text
METHOD
application-path-and-query
timestamp
nonce
base64url(sha256(raw-body))
```

`METHOD` is uppercase. The application path strips an optional `/sypi` prefix
and retains the exact query string. Timestamps outside a 120-second window are
rejected. A nonce is accepted once per device and retained for five minutes.
Pairing accepts a one-time fragment ticket for ten minutes, a display name,
and an ECDSA P-256 public JWK; successful pairing returns a device record and
the current protocol version. Revoking a device also closes its live event
stream.

## 2. Capability manifest and invocation

`GET /api/capabilities` and `GET /api/capability` return a manifest. A module
may also be read at `GET /api/capabilities/<module>`. The manifest has this
shape:

```json
{
  "contract": { "id": "sypi.remote.capabilities", "version": "1.0" },
  "protocolVersion": "0.2",
  "modules": []
}
```

Each module declares an id, name, label, contract version, `core` or
`extension` kind, `available`/`enabled` flags, status, description, feature
names, actions, views, and optional metadata or an unavailable reason. Each
action declares an id, HTTP method and path, description, availability, and an
optional trust requirement and input description. IDs use letters, digits,
`.`, `_`, `:`, and `-`.

`POST /api/capabilities` and `POST /api/capabilities/invoke` accept:

```json
{ "module": "session", "action": "entries", "input": {} }
```

The response is `{ "ok": true, "module", "action", "data" }`. Unknown
modules or actions return `404` with `{ "ok": false, "code", "error" }`;
unavailable actions return `409` with the same shape. Invalid JSON or an
invalid invocation returns `400`.

## 3. Snapshot, entries, and events

`GET /api/snapshot` returns `protocolVersion`, the current session summary,
the most recent transcript entries, managed sessions, agent snapshots, pending
decisions, paired devices without public keys, settings, Tailscale status,
the push public key, legacy capability flags, and the capability manifest.
The session entry window contains at most the latest 240 entries and reports
`entryWindow.start` and `entryWindow.total`.

`GET /api/entries?before=<n>&limit=<n>` returns `{ "entries", "start", "total" }`.
`before` defaults to `total`; `limit` defaults to 240; both are clamped to the
available range and `limit` is capped at 240. The session capability's
`entries` action uses the same window.

`GET /api/models` returns the host's provider and model catalog for the
currently bound session. Each provider has an id, display name, configured and
available flags, one of the safe reasons `available`, `unavailable on host`, or
`configure on host`, and model id/name/input summaries. The response also
contains the current session id and active provider/model reference. It never
contains credentials, OAuth metadata, environment names, provider URLs, or
provider failure details.

`POST /api/models/select` accepts `{ "sessionId", "provider", "id" }`.
The session id must still match the host's bound session, and the requested
model must be in the host's configured available catalog. Success returns the
session id and active provider/model reference. Stale sessions and unavailable
models return `409`; malformed selections return `400`. The browser cannot
configure a provider or initiate provider authentication; unconfigured
providers remain visible only with `configure on host` guidance.

`GET /api/events?after=<revision>` opens an authenticated SSE stream. Each
event envelope carries an increasing numeric `revision`, an ISO timestamp,
a type, and a bounded JSON payload; its SSE `id` equals the revision. A
`gap` event tells a client that its requested revision is older than the
replay window. `message.updated`, `tool.updated`, and `terminal.output` are
transient and are not replayed; other event types are replayable. The stream
sends a 20-second keepalive comment and starts with `retry: 1500`.

The event frame is at most 256 KiB. Event types and timestamps are at most 128
UTF-8 bytes. Payload strings are capped at 16 KiB, payload depth at 6 levels,
arrays and objects at 64 items, and payload nodes at 512. Replay retains at
most 1,000 events or 8 MiB. A slow stream queues at most 512 KiB: transient
frames are dropped first, and the stream closes if replayable data cannot fit.
At most 32 authenticated event streams are open at once; additional requests
receive `429` until an existing stream closes.

## 4. Routes and limits

Except for the public pairing route, all listed API routes require a valid
device signature. JSON errors use an `error` string; capability errors
additionally use `ok: false` and `code`.

| Method   | Path                                                                 | Purpose                                                                     |
| -------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `POST`   | `/api/pair`                                                          | Consume a pairing ticket and register a device (public)                     |
| `GET`    | `/api/snapshot`                                                      | Read the complete current snapshot                                          |
| `GET`    | `/api/events`                                                        | Open the resumable SSE stream                                               |
| `GET`    | `/api/capabilities`, `/api/capability`, `/api/capabilities/<module>` | Read capability metadata                                                    |
| `POST`   | `/api/capabilities`, `/api/capabilities/invoke`                      | Invoke a capability action                                                  |
| `GET`    | `/api/entries`                                                       | Read a bounded transcript window                                            |
| `GET`    | `/api/models`                                                        | Read the host-authoritative provider and model catalog                      |
| `POST`   | `/api/models/select`                                                 | Select one configured available model for the current session               |
| `POST`   | `/api/messages`                                                      | Submit text or up to four attachments; idempotency keys deduplicate retries |
| `POST`   | `/api/agents`                                                        | Run a multi-agent lifecycle command                                         |
| `POST`   | `/api/decisions`                                                     | Resolve a pending permission, confirmation, or question                     |
| `POST`   | `/api/sessions/new`                                                  | Create a session                                                            |
| `POST`   | `/api/sessions/switch`                                               | Switch to a managed session in this project                                 |
| `GET`    | `/api/files`                                                         | List at most 500 project entries                                            |
| `GET`    | `/api/file`                                                          | Read one text file, at most 1 MiB                                           |
| `PUT`    | `/api/file`                                                          | Atomically write one file, at most 1 MiB, with an optional matching etag    |
| `GET`    | `/api/diff`                                                          | Read the working-tree diff                                                  |
| `POST`   | `/api/terminal`                                                      | Start, write, resize, or stop a trusted-project terminal                    |
| `POST`   | `/api/push`                                                          | Register a Web Push subscription                                            |
| `PUT`    | `/api/settings`                                                      | Update port, exposure, notification, and approval settings                  |
| `DELETE` | `/api/devices/<id>`                                                  | Revoke a paired device and close its stream                                 |

Request bodies are capped at 8 MB. Invalid input returns `400`; missing or
invalid authentication returns `401`; trust-gated file and terminal actions
return `403`; missing resources and routes return `404`; stale decisions,
unavailable adapters, and state conflicts return `409`. Unhandled server
failures return `500` with an error string.

Project paths are resolved and symlink-checked inside the trusted project.
Sensitive files require explicit acknowledgement, file writes revalidate the
observed etag, and terminal dimensions are bounded to 20-400 columns and 5-200
rows. At most eight remote terminals may run at once, and each terminal is
stopped after 30 minutes. Agent names are capped at 128 characters, agent ids
at 256, tickets at 256, and task/message text at 128,000 characters.
Optional `node-pty` changes terminal presentation only; it does not change this
route or trust boundary.

Port or exposure changes are persisted while a server is running but return
`restartRequired: true`; the active listener and Tailscale Serve mapping are
not changed until the server is stopped and started again.

Message idempotency keys are reserved while delivery is pending and released
when delivery fails, so a client may retry a failed message with the same key.
