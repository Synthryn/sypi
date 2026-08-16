# @sytui/host-node

Owns the first Node terminal host, parser, encoder, writer, capabilities, mode
leases, and restoration boundary. Only this package may own terminal handles or
create terminal bytes.

The package currently exports only an uninhabited compile-time boundary marker;
Phase 2 replaces it with the host contract.
