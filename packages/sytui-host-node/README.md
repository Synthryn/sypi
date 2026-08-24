# @sytui/host-node

Owns the first Node terminal host, parser, encoder, writer, capabilities, mode
leases, and restoration boundary. Only this package may own terminal handles or
create terminal bytes.

`InputParser` is the incremental, native-free input boundary exposed by this
package. It accepts bounded byte chunks, preserves state across reads, and
emits normalized key, text, paste, mouse, focus, reply, resize, signal, EOF,
control, and typed error events. `SerializedWriter` is the sole offset-tracked
output queue, and `ModeLeaseManager` ref-counts surface-owned terminal modes.

`TerminalSession` composes those boundaries into one lifecycle owner. It
requires complete frames after resize, route changes, suspend/resume, or
uncertain output; it advances a baseline only after every byte is accepted and
restores owned modes in reverse order during close.

Every CSI, OSC, DCS, APC, UTF-8, paste, text, and event stream has an explicit
limit. Incomplete sequences can be advanced by an injected monotonic timestamp;
route generations quarantine delayed bytes from a previous terminal owner.
Unsupported controls are consumed as controls and never become application
text. `encodeTerminalTransaction` is the pure frame-to-transaction boundary:
plain output is control-free, ANSI is conservative, and named terminfo profiles
fall back to a native-free ANSI profile.

OSC 8 is an opt-in presentation feature, not a general URI transport. The
encoder emits hyperlinks only for control-free `http:`, `https:`, and `mailto:`
URIs. Other link metadata, including `file:`, `javascript:`, and `data:`
schemes, remains visible as plain text and never becomes terminal hyperlink
bytes. This host-side filter is the security boundary; `CellFrame` remains a
terminal-neutral semantic value.

`CapabilityLedger` resolves independent per-feature evidence for one route and
capability epoch. User disable and end-to-end observations take precedence;
conflicting peers, identity-only hints, silence, and stale evidence stay
unknown. `ProbeBroker` starts typed optional queries only after the first usable
frame, holds one exclusive parser lease, bounds replies and time, and
quarantines stale route, epoch, and lease tails. Probe queries contain no
terminal bytes. Native POSIX handles and ConPTY adapters remain separate host
responsibilities.

`AccessibilityNativeHost` is an optional injected transport seam for a
cooperating native host. It carries versioned SyTUI snapshots and validated
actions only; it does not include AccessKit, claim physical OS accessibility
support, or become a requirement for PTY, SSH, rendering, input, or scheduling.

`createLineAccessibilityHost` adds a host-neutral newline-delimited adapter for
controlled integrations and tests. Its injected `writeLine` callback receives
canonical JSON without the trailing line feed. Call `announce()` first, then
feed the peer's `hello` line before publishing a projection. The negotiated
line carries focus, values, redaction markers, live-region updates, and
validated action/resync messages. Limits cover each line, partial input, and
one feed call; malformed or unnegotiated input fails closed. The adapter owns
no OS accessibility API and is not evidence of screen-reader or platform
support.

`createRouteScopedClipboardProvider` supplies an injected native clipboard
provider or an explicitly enabled OSC 52 transport. Route ID and generation
must match on every operation; stale operations fail closed. OSC 52 encoding is
pure and bounded, uses direct BEL-terminated sequences for mobile/Termux
routes, and wraps tmux routes with the tmux passthrough envelope. OSC 52 read
and write policy is disabled by default; every read requires a direct user
gesture, writes require a user gesture, and private payloads remain denied
unless the host explicitly allows them. This module does not spawn a process or
write terminal output itself.

This package is a supported low-level host for controlled SyTUI consumers, not
a public stability promise. Read the [support and handoff
matrix](../sytui/STABILITY.md) for the Node baseline, route behavior, lifecycle
ownership, and terminal cells that remain unclaimed until physical matrix
testing is complete. A route that cannot prove its capabilities falls back to
control-free output rather than guessing.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
