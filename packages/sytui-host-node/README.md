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
text. Encoder transactions, capability probes, native POSIX handles, and
ConPTY adapters remain separate follow-on host responsibilities.
