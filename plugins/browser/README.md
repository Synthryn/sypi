# Browser (optional)

`@sypi/browser` is separately installed; core neither imports nor bundles it. Until it
is installed there are no browser tools or commands, and uninstalling it removes them
and stops its browser.

## Engine

The plugin drives a **locally installed Chromium-family browser** (Google Chrome,
Chromium, Microsoft Edge or Brave) over the DevTools protocol, headless by default, with a
throwaway profile directory. The first match wins: the configured `engine.executable`,
then the standard application paths, then well-known command names on `PATH`.

**Nothing is downloaded.** If no engine is found, `browser.open` refuses and says what
to install; it never fetches a browser for you. The install review shows this engine
disclosure in the tool descriptions.

## Tools

| Tool                 | What it does                                                                       |
| -------------------- | ---------------------------------------------------------------------------------- |
| `browser.open`       | Open a URL (active tab, or `newTab`) and wait for the load; returns the tab handle |
| `browser.read`       | The open page as Markdown plus up to 50 links (untrusted text)                     |
| `browser.screenshot` | JPEG of the viewport or full page, shown inline                                    |
| `browser.har`        | Write this visit's network activity to `.sypi/har/<name>.har`                      |
| `browser.click`      | Click an element given by CSS `selector` or its visible `text`                     |
| `browser.type`       | Type `value` into a text field (replacing it), optionally `submit` with Enter      |
| `browser.select`     | Choose a `<select>` option by `value` or visible `label`                           |
| `browser.scroll`     | Scroll an element/text into view, `to` top/bottom, or by `pixels`                  |
| `browser.wait`       | Wait for a selector, text or `networkIdle` (default 10 s, at most 30 s)            |
| `browser.eval`       | One read-only expression; JSON result capped at 6000 characters                    |
| `browser.tabs`       | `list`, `switch` or `close` tabs (at most 8)                                       |
| `browser.close`      | Close every tab and stop the engine                                                |

Each tool is a separate `tool.invoke` consent. Screenshots are downscaled to fit one
result frame (64 KiB). HAR files hold URLs, headers, timings and sizes; credential
headers (`authorization`, `cookie`, `set-cookie`, `proxy-authorization`) are
redacted and response bodies are not stored. An existing file is never overwritten.

## Interaction

Pages persist across calls, so a multi-step flow works: `open`, `type` into the fields,
`select`, `click` the button, `wait` for the result, `read`. Tabs have handles (`t1`,
`t2`, ...): `open` with `newTab: true` makes a tab and activates it, `browser.tabs`
lists, switches and closes them. `click`, `type`, `select` and `scroll` accept
`screenshot: true` to return a picture of the result. Typed text is never echoed back.

- `click`, `type` and `select` act on the page's current address, read from the engine
  just before the action (a page can navigate itself). Each action goes through the same
  per-host approval as `open` before any input reaches the page: choose "allow for the
  session" to stop being asked for that host, while "allow once" covers only that one
  call, so the next action asks again. A refusal stops the action. A navigation the action starts is
  waited for, and a document from a host not yet approved prompts like a redirect would.
  `scroll` and `wait` change nothing and ask nothing beyond the tool's own consent.
- New windows (`target=_blank`, `window.open`) are never opened: the engine pauses them
  as they appear, every request is held and the window is closed, and the next
  `click`/`type`/`select`/`scroll` result says how many were blocked.
- `browser.eval` is approved on **every call**, whatever was allowed before. The engine
  itself rejects expressions with side effects (it evaluates with side-effect checking
  on), and results that are not plain JSON are refused.
- Element lookup considers visible elements only; with several matches the first is
  used and the result says how many there were.

## Destinations and consent

Every host the browser loads a document from needs its own approval, using the same
network destinations as `search-fetch`. List each allowed host in the package settings
(Settings → **Plugins** → **Package settings** → **Browser settings**):

```json
[
  {
    "origin": "local:sypi-browser",
    "packageId": "browser",
    "value": {
      "engine": { "executable": "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" },
      "navigationTimeoutMs": 30000,
      "destinations": {
        "docs.example.org": {
          "destinationId": "docs",
          "destinationRevision": "actual-host-revision"
        }
      }
    }
  }
]
```

`engine` and `navigationTimeoutMs` are optional, as are `headless` (true; false opens a visible window at the next browser start), `idleCloseMinutes` (0 = never, 0–240; closes the browser after that long without a browser tool call), `maxTabs` (8, 1–16) and `screenshotQuality` (80, 20–95; the first attempt, which steps down when the image does not fit one host frame). All are read afresh for each call. A host that is not listed is refused
before any prompt or engine start. The host asks for approval and checks the address
with one plain GET of the page URL (no cookies) before the browser navigates; that
request is the consent and address-safety step, so the engine's own load is a second
request to the same URL.

Redirects and frames that load a document from another host trigger the same approval
for that host, and a denial blocks the load. Page-initiated navigations after `open`
returns are blocked unless the host was already approved.

## Limits

- Subresources (images, scripts, XHR) are not gated per host; only documents are.
- A DNS change between the approval check and the engine's own lookup is not detected.
- Up to 8 tabs share one engine; the engine and tabs stay alive until `browser.close`,
  uninstall or shutdown.
- Clicks are real mouse events at the element's centre; drag, hover, file upload and
  dialogs are not supported. `networkIdle` ignores WebSocket and event streams.

## Build

Build core first (`pnpm run build`), then in this directory run
`pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false`,
`pnpm run build` and `pnpm run pack`. The installed process has only the Node runtime
dependency.
