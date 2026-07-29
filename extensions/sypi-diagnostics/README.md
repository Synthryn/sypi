# sypi-diagnostics

Anonymous error and command-count reporting, asked once and revisitable, built
so that the interesting question — _what can leave this machine?_ — has a short
answer a test can prove.

## The unconfigured state is the shipped state

No endpoint is configured. `registerDiagnostics` resolves the endpoint first and
returns `false` when there is none: **no hooks, no `/diagnostics` command, no
consent prompt, no state file, no network**. That is not a guard sprinkled
through the code, it is the first line of the domain, and a test asserts each
of those absences. A build with no endpoint behaves exactly as it did before
this directory existed.

The endpoint resolves from `SYPI_DIAGNOSTICS_ENDPOINT`, then `endpoint` in
`~/.pi/agent/sypi/diagnostics.json`, then the shipped constant in `config.ts`
(empty). It must be `https`, or `http` on a loopback host for a local relay;
anything else resolves to nothing rather than being downgraded and sent. The key
resolves the same way and is write-only: it ships in a distributed binary, so it
is public the moment it ships and may grant nothing but write.

The domain is deliberately **not** registered in the `pi.extensions` manifest.
Whether reports ship to users at all is a decision about exposing a private host
that has not been taken; adding the line is the whole of shipping it.

## What leaves

Errors, counts, and the machine's shape:

| field               | value                                                                 |
| ------------------- | --------------------------------------------------------------------- |
| `spec` / `release`  | the spec set and release this build implements                        |
| `platform` / `arch` | one of a fixed enum, or `<other>`                                     |
| `node`              | major version, an integer                                             |
| `commands`          | slash-command name → count, for commands registered by shipped code   |
| `toolErrors`        | tool name → count, for tools this build registered                    |
| `providerStatus`    | HTTP status → count, for provider responses at 400 and above          |
| `errors`            | error class name, capture-site code, shipped-code stack frames, count |

## What cannot leave

There is no free text in a report. Not a redacted message — no message.

- **Error messages are never sent.** An error contributes its class name, the
  constant naming its capture site, and its frames. The message is not read, not
  hashed, not truncated: it never reaches a builder.
- **Paths collapse to shipped code or to `<external>`.** A frame is emitted only
  from a `sypi-*` directory segment onward, so no directory above it — a home
  directory, a repository name, a customer's project — can be part of it. The
  marker is narrower than the tree it matches on purpose: `core/` and
  `extensions/` are names a user's own repository is likely to have too.
- **Command arguments are never parsed.** Only the name after the leading `/`,
  and only when the file that registered it is shipped code — a user's own
  prompt template or skill counts as `<other>`, name included.
- **No identifier of any kind.** No install id, no machine id, no session id, no
  user id, no client timestamp. Two reports from one machine are not linkable by
  anything this client sends.
- **Nothing is retained locally.** Counters live in memory for the session. The
  state file holds consent and the rate-limit budget, never report content.

The allowlist is admission, not removal: every field is constructed from a
permitted shape — an enum member, an integer, an identifier matching a fixed
pattern, a path segment under a shipped directory — or replaced by a constant.
There is no filter to forget to update, because there is nothing to filter.

`test.ts` proves the absences against an error whose message, stack, and
arguments all carry a home path, a credential, a prompt, a filename and a
repository name.

## Consent

Asked **once**, ever. `askedAt` in `diagnostics.json` is the only gate — not a
profile, not a version, not a session — so an update, a new profile, or a
reinstall over the same state never re-asks.

The host's own first-run analytics answer counts as an answer: if
`enableAnalytics` is already set in `settings.json`, it is imported as the
decision and nothing is asked. (That setting is inert in this build — it is
stored and read by nothing else — but a user who answered it has answered.)

A dismissal is a decline, and the line shown before the prompt says so, so `esc`
is an answer rather than a cancel with a hidden side effect. Without a UI the
ask is deferred, not assumed: nothing is recorded and nothing is sent.

Declining is not a degraded mode. With consent denied nothing is collected at
all — the hooks return before they count, so there is no buffer to leak later.

`/diagnostics` opens a centered board over what is shared, where it goes (host
only, never the key), how much budget is left and how long reports live at the
endpoint; `y` shares, `n` stops. `/diagnostics on|off` is the fast path.

## Rate limiting, and failing closed

Every check runs before a body exists: consent, endpoint, something worth
sending, size, breaker, budget.

- A **token bucket** of 12, refilling one per 15 minutes, lives in the state
  file rather than in memory, so a process crash-looping cannot reset its own
  allowance.
- A **breaker** stops sending entirely after a failure, backing off from 5
  minutes to a day. Nothing retries.
- The in-memory error queue is **bounded** at 32 distinct faults; past that,
  captures are dropped rather than queued.
- A report over 16 KiB is dropped, not trimmed and not held.
- A refused flush **discards** what it was holding. There is no spool on disk,
  so a machine that cannot reach the endpoint accumulates nothing.

Retention is 90 days at the endpoint, stated on the board next to the consent it
qualifies, and nothing at all on the user's machine.

Every hook body runs inside a wrapper that turns a fault here into a counted
error rather than a thrown one, so this domain can never break a turn.
