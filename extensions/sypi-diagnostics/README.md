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

| field               | value                                                                    |
| ------------------- | ------------------------------------------------------------------------ |
| `spec` / `release`  | the spec set and release this build implements                           |
| `platform` / `arch` | one of a fixed enum, or `<other>`                                        |
| `node`              | major version, an integer                                                |
| `install`           | a random UUID, minted on first grant                                     |
| `commands`          | slash-command name → count, for commands registered by shipped code      |
| `toolCalls`         | tool name → count, every completed invocation                            |
| `toolErrors`        | tool name → count, the subset that failed                                |
| `providerStatus`    | `provider:status` → count, for provider responses at 400 and above       |
| `errors`            | class name, capture-site code, shipped-code frames, count, and sometimes |
|                     | the message — see below for exactly when                                 |

## What cannot leave

- **An error message leaves only through two gates, and only ours.** The first
  is provenance: the error's own first stack frame — which is where the runtime
  records the `new` that built it — must resolve to shipped code. A dependency's
  error, a thrown non-`Error`, and an error whose stack touches nothing shipped
  all fail it. The second is shape: the message must read as plain prose. Every
  word is letters, or digits, or punctuation alone — **never letters and digits
  mixed**, which is what a key, a hash, an id, a version and a filename all are
  and what no word of English is. There must be at least two words, no word may
  run past 24 characters, and the whole must fit in 120. A space is the only
  separator, so a message carrying a newline is embedded content rather than a
  sentence and does not leave.

  The shape gate is not belt-and-braces. Our own messages interpolate absolute
  paths, credentials, and whole lines out of the user's files — one real
  message reports an invalid patch line by quoting that line back. Provenance
  alone would therefore ship exactly what the line above promises never to
  ship. What survives both gates is the fully authored message, such as
  `apply_patch contains no file sections`. Everything else contributes its
  class name and nothing more.

- **Paths collapse to shipped code or to `<external>`.** A frame is emitted only
  from a `sypi-*` directory segment onward, so no directory above it — a home
  directory, a repository name, a customer's project — can be part of it. The
  marker is narrower than the tree it matches on purpose: `core/` and
  `extensions/` are names a user's own repository is likely to have too.
- **Command and tool names are origin-checked, never taken as given.** A command
  contributes only the name after the leading `/`, arguments unparsed. A tool
  contributes its name only when the file that registered it is shipped code or
  the host's own built-in marker. A user's prompt template, and a third-party
  extension's tool, count as `<other>` — name included. Being registered right
  now is not the question, because a third party's tool is registered too.
- **One identifier, random and only random.** `install` is a UUID minted on
  first grant from the platform's random source: nothing about the machine, the
  account, or anything else on disk contributes to it. It makes this install's
  reports group together over time, and links to nothing else, ever. It is
  admitted in UUID shape only, so a hand-edited state file sends no id rather
  than sending whatever was written there.
- **Nothing is retained locally.** Counters live in memory for the session. The
  state file holds consent, the install id and the rate-limit budget, never
  report content, and is written owner-only.

The allowlist is admission, not removal: every field is constructed from a
permitted shape — an enum member, an integer, an identifier matching a fixed
pattern, a path segment under a shipped directory — or replaced by a constant.
There is no filter to forget to update, because there is nothing to filter.

`test.ts` proves the absences against an error whose message, stack, and
arguments all carry a home path, a credential, a prompt, a filename and a
repository name.

## Consent

Asked **once**, ever, and only by us. `askedAt` in `diagnostics.json` is the
only gate — not a profile, not a version, not a session — so an update, a new
profile, or a reinstall over the same state never re-asks.

**No other setting is read as an answer.** Answering some other vendor's
question about that vendor's analytics tells us nothing, so it grants us
nothing: with no answer to our own prompt, nothing is transmitted. A state file
written by an older build that did import such an answer fails schema
validation and reads back as unanswered, which asks again rather than migrating
a consent nobody gave us.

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

## Observing a crash without catching it

Crashes are captured through `uncaughtExceptionMonitor`, the one process event
that cannot alter what happens next: it runs before any `uncaughtException`
listener and before the runtime's default action, and installing it suppresses
neither. Unhandled rejections arrive the same way — with no `unhandledRejection`
listener anywhere in the product, the runtime raises them as uncaught
exceptions. **A crash still crashes**; this domain only watches it go past, and
the capture runs through the same allowlist as everything else, under its own
site code.

The listener is installed only when the domain activates and removed on
`session_shutdown`.

**Known gap: a captured crash is usually never sent.** Counters live in memory
and the design refuses a disk spool, so a fault that ends the process takes the
report with it — the host's own handler calls `process.exit(1)` immediately
after ours records. What survives is a crash the process outlives long enough
to reach a flush. Closing this means persisting the bounded error queue across
restarts, which trades away the "nothing retained locally" guarantee above and
is a decision to take deliberately, not a detail to slip in.
