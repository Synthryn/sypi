# @sytui/host-node

Owns the first Node terminal host, parser, encoder, writer, capabilities, mode
leases, and restoration boundary. Only this package may own terminal handles or
create terminal bytes.

`InputParser` is the incremental, native-free input boundary currently exposed
by this package. It accepts bounded byte chunks, preserves state across reads,
and emits normalized key, text, paste, mouse, focus, reply, resize, signal,
EOF, control, and typed error events.

Every CSI, OSC, DCS, APC, UTF-8, paste, text, and event stream has an explicit
limit. Incomplete sequences can be advanced by an injected monotonic timestamp;
route generations quarantine delayed bytes from a previous terminal owner.
Unsupported controls are consumed as controls and never become application
text. Terminal handles, writer bytes, capability probes, and mode leases remain
future host responsibilities.
