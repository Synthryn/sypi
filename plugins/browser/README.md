# Browser (optional)

`@sypi/browser` is separately installed; core neither imports nor bundles it. Until it
is installed there are no browser tools or commands, and uninstalling it removes them
and stops its browser.

## Engine

The plugin drives a **locally installed Chromium-family browser** (Google Chrome,
Chromium, Microsoft Edge or Brave) over the DevTools protocol, headless, with a
throwaway profile directory. The first match wins: the configured `engine.executable`,
then the standard application paths, then well-known command names on `PATH`.

**Nothing is downloaded.** If no engine is found, `browser.open` refuses and says what
to install; it never fetches a browser for you. The install review shows this engine
disclosure in the tool descriptions.

## Tools

| Tool                 | What it does                                                   |
| -------------------- | -------------------------------------------------------------- |
| `browser.open`       | Open a URL and wait for the load event                         |
| `browser.read`       | The open page as Markdown plus up to 50 links (untrusted text) |
| `browser.screenshot` | JPEG of the viewport or full page, shown inline                |
| `browser.har`        | Write this visit's network activity to `.sypi/har/<name>.har`  |
| `browser.close`      | Close the page and stop the engine                             |

Each tool is a separate `tool.invoke` consent. Screenshots are downscaled to fit one
result frame (64 KiB). HAR files hold URLs, headers, timings and sizes; credential
headers (`authorization`, `cookie`, `set-cookie`, `proxy-authorization`) are
redacted and response bodies are not stored. An existing file is never overwritten.

## Destinations and consent

Every host the browser loads a document from needs its own approval, using the same
network destinations as `search-fetch`. List each allowed host in the package settings
(profile editor, **Plugins**, **Review package settings**):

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

`engine` and `navigationTimeoutMs` are optional. A host that is not listed is refused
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
- One page at a time; the engine and page stay alive until `browser.close`, uninstall
  or shutdown.

## Build

Build core first (`pnpm run build`), then in this directory run
`pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false`,
`pnpm run build` and `pnpm run pack`. The installed process has only the Node runtime
dependency.
