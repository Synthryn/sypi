# Browser relay: drive your own Chrome

The browser plugin can use tabs you already have open in your own Chrome instead of launching a
browser of its own. It is off by default (`chromeRelay` in the browser settings, which cannot be
combined with `attachUrl`).

## Set up

1. Turn on **Drive my own Chrome (relay)** in the browser package settings.
2. In Chrome open `chrome://extensions`, enable Developer mode, **Load unpacked**, and pick the
   `extension` folder of the browser package. `/browser pair` prints its path.
3. Run `/browser pair`. It shows a pairing token once. Paste it into the extension's popup. Only
   the token's SHA-256 is kept (`relay-pairing.json`, mode 0600, in the plugin's state folder);
   running `/browser pair` again replaces the pairing and drops the connected extension.
4. Ask the agent to use `browser.tabs` with `available`, then `attach` with a tab id. You approve
   the tab in a Chrome window that names its title and origin. Every later tool call works on
   that tab like on any other.

The status line shows `Chrome relay: ...` with how many tabs are attached and, after a detach,
why (you closed the tab, clicked Cancel on Chrome's debugging bar, or the extension dropped).

## How it works

The plugin listens on `127.0.0.1` (setting `relayPort`, default 17923). The extension's service
worker opens a WebSocket there and carries DevTools commands (`chrome.debugger`) for approved
tabs. The plugin presents this to its existing browser code as a DevTools endpoint, so the
tools need no separate path.

**WebSocket rather than Native Messaging.** Native Messaging would need a host binary and an
OS-level manifest written outside the plugin (a plugin action with its own consent). A
loopback WebSocket needs neither, and each connection is checked here (below). Revisit if
Chrome stops letting extension service workers open loopback sockets.

## Threat model

**Assets:** the logged-in sessions and page contents of the tabs you approve; the ability to act
as you on those origins; the pairing token.

| Attacker                                      | What they try                                                              | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Malicious web page                            | Open `ws://127.0.0.1:<port>` from script, or rebind a DNS name to loopback | A page always sends its own `Origin`; only a `chrome-extension://<id>` Origin is accepted, and only the one id pinned at pairing (the first extension to present a fresh token); another extension id is refused even with the token. `Host` must be a loopback name with the bound port, which also defeats DNS rebinding. No plain HTTP surface. Token still required.                                                                                                                                                                                                                                                                                                                                                                                        |
| Other local process                           | Connect and issue commands                                                 | Needs the token: sent as a WebSocket subprotocol, compared in constant time to the stored hash. The token is never in a URL or log. An unpaired relay refuses everyone. A new valid connection replaces, rather than joins, the old one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Another extension                             | Message or read this extension                                             | The extension has no `externally_connectable` and no content scripts; the token sits in `chrome.storage.local`, which other extensions cannot read. Chrome shows its own debugging bar on attached tabs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Prompt injection (page text steers the agent) | Make the agent attach other tabs or visit other sites                      | The agent can only attach a tab after you approve its title and origin in the extension (a prompt the agent cannot answer), and the plugin approves each origin it navigates to (`allowedHosts` or the host's per-destination consent). The extension forwards DevTools commands and events only while the tab's current top-level origin is one you approved for that attach. A redirect, link or script that moves the tab to another origin suspends forwarding and asks you again; declining detaches the tab. A tab the agent opened asks before its first navigation to each origin, and a `Page.navigate` to an unapproved origin asks before it is sent. Tabs the agent opened itself are the only ones it may close; yours are detached, never closed. |

**Residual risks.** An attached tab is as powerful as you are on that origin until you detach
it; approve only what you would let the agent do by hand. Malware running as your user can read
the token from Chrome's profile or intercept loopback. Chrome's debugger API shows a warning bar
that the extension cannot remove. The pairing token is a long-lived secret until re-paired.
Navigation inside an approved tab to another origin is gated twice: by the plugin's origin consent and by the extension's per-origin question. A page can load for a moment in your Chrome before the extension notices the origin change; nothing from it is shared until you approve.
