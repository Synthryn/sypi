# jardopi-notify

Fires a native desktop banner when a long turn finishes, so you get a ping after
tabbing away during a build, a test sweep, or a night batch. It hooks Pi's
`turn_start` / `turn_end` seams: it times each turn and notifies only past the
profile's `notify.minSeconds` threshold (default 30s), so short interactive turns
stay silent. The banner is cross-platform and shells out via `pi.exec` with an
argv array (never a shell string): macOS `terminal-notifier` falling back to
`osascript`, Linux `notify-send`, Windows a PowerShell WinRT toast; inside tmux
the macOS banner wires click-to-focus back to the originating pane. A missing
tool degrades to the next candidate and, failing all, stays silent -- a
notification never errors the turn. An optional ntfy phone-push (a single HTTPS
POST) rides along only when the profile turns it on; the default is a local
banner and nothing else. No LLM, no model-facing tool, no new command. Only the
top-level interactive session notifies -- a headless subagent never does.

Configure it under a `notify` key in your active profile
(`~/.pi/agent/jardopi/profiles/<name>.json`), all fields optional:

```json
{
  "notify": {
    "enabled": true,
    "minSeconds": 30,
    "ntfy": {
      "enabled": false,
      "server": "https://ntfy.sh",
      "topic": "my-secret-topic",
      "priority": "high"
    }
  }
}
```

- `enabled` -- master switch for the local banner (default on).
- `minSeconds` -- only turns at least this long notify (default 30).
- `ntfy.enabled` -- turn on the optional phone push (default off). Requires a
  `topic`; `server` defaults to the public `https://ntfy.sh`, `priority` is an
  optional ntfy header.

The push bearer **token is a secret and never lives in the profile JSON** -- it
is stored in the OS keyring (macOS Keychain, Windows Credential Manager, Linux
Secret Service) via `@napi-rs/keyring` (T-276). To set it, add
`notify.ntfy.token` to your profile once: on the next long turn the extension
migrates that value into the keyring and strips it back out of the profile file.
Thereafter the token is read only from the keyring. If the push is enabled but no
token is stored, the push is skipped and you are warned once -- the turn is never
broken. A mistyped non-secret setting likewise falls back to its default and warns
you once, rather than being silently ignored.

Laws: L1 (imports only `jardopi-core`), L2 (no model-facing tool, no new
command), L3 (config lives in the profile under `~/.pi`; turn timings are
in-memory per session), L7 (dependency-free -- native tools via `pi.exec`, ntfy
via plain `fetch`).
