# jardopi-netpeek

Read the browser's **Network tab** directly, so the agent no longer needs you to copy-paste cURL commands and response bodies into the chat. It exposes **one** model tool, `netpeek`, with five ops (L2 — one tool per domain, behaviour selected by `op`):

- **`attach`** — connect to a Chromium-based browser's Chrome DevTools Protocol endpoint over `ws://localhost:9222` (the browser must be launched with `--remote-debugging-port=9222`), subscribe to the **Network** domain, and buffer request/response events into in-memory extension state. It auto-detects **any** Chromium browser installed (Chrome, Chromium, Edge, Brave, Vivaldi, Arc, Opera) and, if nothing answers on the port, prints the exact per-OS launch command for the browsers it found (macOS `open -a "<Browser>" --args --remote-debugging-port=9222`, plus Linux/Windows forms). Nothing is hardcoded to one browser.
- **`list`** — a compact, filterable table (`id method status size host path`), ~10 tokens/row. Filter by `method`, `host`, `path`, `status`, and cap rows with `limit`.
- **`get <id>`** — the full request + response for one id, including the body (fetched live via `Network.getResponseBody`, base64 payloads decoded and binary bodies flagged rather than dumped).
- **`curl <id>`** — a reproducible cURL for one request (method, URL, headers, body), with credential **values** redacted.
- **`har <file>`** — import a DevTools **"Export HAR"** file and read it with the same `list`/`get`/`curl` ops. This is the fallback for locked-down work browsers where the `--remote-debugging-port` flag is blocked: export a HAR from the Network panel and point netpeek at it — no live connection needed.

The CDP client is built over an **injectable transport seam** (`cdp.ts`), the same shape as `jardopi-mcp`/`jardopi-code-intel` but carried over a WebSocket (each WebSocket message is one complete JSON frame, so there is nothing to re-frame). The whole flow — attach, event capture, body fetch, HAR import — is tested against an in-memory fake with **no live browser**. Zero runtime dependencies: raw WebSocket + JSON, feature-detected so a host without a global `WebSocket` (pre-Node-22) degrades to a clear "use `op:\"har\"`" error instead of crashing (L7). It is on-demand and stateless on disk — the capture buffer lives only in memory, capped so a long session stays within the machine's memory ceiling, and nothing is ever written to the repo or `~/.pi` (L3).

## Security

Network traffic carries the highest-value secrets on the machine — session cookies, bearer tokens, API keys. **Every captured request and response is scrubbed before it enters model context** (`redact.ts`), in two layers:

1. **Name-based stripping** — headers and URL query params whose _name_ is credential-shaped (`Cookie`, `Set-Cookie`, `Authorization`, `X-Api-Key`, `?access_token=…`, …) have their value replaced with `[redacted]`. This is essential because a session cookie is often low-entropy and its header name is not a `key=value` assignment, so a generic secret scanner would miss it.
2. **Value-based masking** — every remaining body, header value, and URL runs through jardopi-core's `maskContent` (the same shape-preserving, deterministic masking the `jardopi-redact` extension is built on), catching provider-prefixed tokens and JWTs embedded anywhere.

netpeek imports only `jardopi-core` (L1) — it shares the redaction primitives with `jardopi-redact` rather than importing it. When `jardopi-redact` is also installed, its `tool_result` hook re-scans netpeek's output session-wide (its entropy + recurrence passes) as a third, host-level layer. The `curl` output is deliberately credential-redacted: the command stays structurally complete and reproducible, but the model never receives a live cookie or bearer, even inside a runnable command — fill the real credential in yourself when replaying.
