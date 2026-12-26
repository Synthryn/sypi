# Browser

The plugin gives the agent tools to drive a local browser; removing it removes them
and stops the browser.

## Install

```sh
sypi --plugin install browser
```

Or open `/plugins` in a session, choose **Browser**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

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
| `browser.snapshot`   | Accessibility tree with a ref (`e12`) on each actionable element                   |
| `browser.frames`     | List the page's iframes and their handles (`f0` is the top page)                   |
| `browser.drag`       | Press on one element, move, release over another                                   |
| `browser.upload`     | Put workspace files into a file input                                              |
| `browser.dialog`     | Accept or dismiss the JavaScript dialog holding the page                           |
| `browser.viewport`   | Set the page size, optionally as a phone (touch, mobile layout), or `reset`        |
| `browser.console`    | Console messages and page errors of the tab                                        |
| `browser.close`      | Close every tab and stop the engine                                                |

Each tool is a separate `tool.invoke` consent. `click`, `type`, `select`, `drag`, `dialog`, `har`, `eval` and `upload` ask on every call. Screenshots are downscaled to fit one
result frame (64 KiB). HAR files hold URLs, headers, timings and sizes, with mode 0600; secrets in addresses are masked, also in an address nested inside another.
Headers and address parameters named like a credential (`authorization`, `cookie`, tokens, keys,
`code`, signatures) and other recognised secrets are replaced with `[redacted]`; request and
response bodies are not stored. An existing file is never overwritten. A secret under a name of
your own that looks like ordinary text is kept, so treat the file as private.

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
- In the browser this package starts, new windows (`target=_blank`, `window.open`) never
  load: every document they ask for is refused, the window is closed, and the next
  `click`/`type`/`select`/`scroll` result says how many were blocked. In a browser you run
  yourself (attach or relay) they are not blocked.
- `browser.eval` is approved on **every call**, whatever was allowed before. The engine
  itself rejects expressions with side effects (it evaluates with side-effect checking
  on), and results that are not plain JSON are refused.
- Element lookup considers visible elements only; with several matches the first is
  used and the result says how many there were.

## Snapshots, refs and frames

`browser.snapshot` returns the page's accessibility tree as indented lines; buttons, links, fields
and other actionable elements carry a ref such as `[ref=e12]`. `click`, `type`, `select`, `scroll`,
`drag` and `upload` accept `ref` in place of `selector`/`text`. A ref stays the same while the page
lives (a second snapshot reuses it) and is retired by a navigation: using it afterwards fails with a
message saying the page navigated, and the retired number is never reused. Refs are per tab.

`browser.frames` lists the iframes with handles (`f0` is the top page, then `f1`, ...). Pass `frame`
to `click`, `type`, `select`, `scroll`, `drag`, `upload` or `snapshot` to act inside one.

`browser.dialog` answers a JavaScript dialog (`alert`, `confirm`, `prompt`, `beforeunload`) with
`accept` or `dismiss` (`text` fills a prompt). While a dialog is open the page answers nothing, so
the click that raised it returns at once saying so, and every other page tool fails until the dialog
is answered.

`browser.console` returns the tab's console messages and uncaught page errors, newest last. Each
tab keeps the newest `consoleMaxLines` of them (10–500, default 200) and the result counts the ones
dropped; `clear: true` forgets what it returned. Console text is untrusted page content. Nothing is
traced, profiled or recorded, and there is no clipboard or device emulation.

`browser.drag` is a mouse drag between two elements that are on screen (`from` and `to` each take a
`selector`, `text` or `ref`); it does not carry files or text between windows.

## File uploads

`browser.upload` puts files into a file input. Paths are resolved inside the workspace the host
grants (symbolic links are followed first): anything outside it, a directory or a missing file is
refused. `browser.upload` is an every-call tool: each call asks for approval on its own, showing the
file paths, and no session or saved grant (and no `allowedHosts` entry) covers a later call. The
approval does not name the page's host; that is approved separately before the files are sent. The
`allowUploads` setting (`ask`, the default, or `deny`) turns the tool off entirely.

## Attaching to your own browser

Set `attachUrl` (user-only; Settings → **Plugins** → **Package settings** → **Browser settings**)
to the DevTools address of a Chrome you started yourself, for example
`http://127.0.0.1:9222` after `chrome --remote-debugging-port=9222`. Only `127.0.0.1`, `::1` and
`localhost` over plain `http` are accepted, and the address must also be listed under
`destinations` (as `127.0.0.1:9222`, with **Private addresses** and **Loopback development** both
switched on in that destination, or the plain-HTTP loopback address is refused) because the attach is confirmed through the same
per-destination approval as a page: every time the browser attaches, even when the host is in
`allowedHosts`. The plugin opens its own background tabs, never touches your existing windows (new
windows opened by its pages are still blocked), and on `browser.close`, idle close or shutdown it
closes the tabs it made and detaches. Your browser keeps running. `headless`, `engine.executable`
and the temporary profile do not apply while `attachUrl` is set.

While `attachUrl` is set the tools act in your own signed-in browser, so the tool text tells the
model to act there only as asked. `/browser [visible|headless]` (no word toggles) chooses a
visible or headless browser; it stops a running browser so the choice applies at the next start,
and does not apply to your own browser. The command is hidden by default; remove `browser` from
`pluginViews.hiddenCommands` to show it. Dialogs (alert, confirm, prompt) never hang a call:
the call reports them and `browser.dialog` answers.

## Downloads, screenshots and idle tabs

Page downloads are refused unless `allowDownloads` is `allow`, which saves them under
`.sypi/downloads` in the workspace. `screenshotDir` (an absolute folder, or one inside the
workspace) also saves every `browser.screenshot` there; empty saves nothing. With
`freezeOnTurnEnd` on, open tabs are suspended when a turn ends and wake on the next browser call.
All three are user-only settings except `freezeOnTurnEnd`.

## Allowed hosts

`allowedHosts` (user-only; comma-separated `host` or `host:port`) lists host names that need no
approval prompt for `open` or for acting on a page there. Listed hosts do not need a `destinations`
entry. Only the question is skipped: before each load the plugin resolves the name and refuses it
when any address is loopback, link-local, private, shared or otherwise not public. IP addresses and
`localhost` cannot be listed (the setting is rejected); use `destinations` for those. This check
runs in the plugin, not in the host's destination machinery, so a name that changes its answer
between the check and the browser's own lookup is not caught. A redirect, frame or navigation to a
host that is not listed still asks.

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

`engine` and `navigationTimeoutMs` are optional, as are `attachUrl`, `allowUploads`, `consoleMaxLines`, `allowedHosts` (above), `headless` (true; false opens a visible window at the next browser start), `freezeOnTurnEnd` (false), `screenshotDir` (empty), `allowDownloads` (`deny`), `idleCloseMinutes` (0 = never, 0–240; closes the browser after that long without a browser tool call), `maxTabs` (8, 1–16) and `screenshotQuality` (80, 20–95; the first attempt, which steps down when the image does not fit one host frame). All are read afresh for each call. A host that is not listed is refused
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
- Clicks and drags are real mouse events at the element's centre; hover and drag-and-drop
  between windows are not supported. Clicks inside cross-origin iframes that run in their own
  process are not checked. `networkIdle` ignores WebSocket and event streams.
