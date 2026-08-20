# @sytui/solid

This private experimental adapter uses Solid's documented `solid-js/universal`
renderer seam to build a bounded SyTUI host tree. Solid signals, effects,
components, cleanup, and errors remain inside the adapter; a completed update
publishes one complete framework-neutral SyTUI scene transaction.

The adapter does not write terminal bytes, emulate the DOM, or expose Solid
nodes in the SyTUI contracts. Solid Universal `1.9.x` is the supported peer
range for this incubator package; support remains experimental until the
conformance and performance gates are green.

Node must resolve Solid's reactive client condition, for example with
`node --conditions=browser`. The adapter rejects Solid's non-reactive server
condition with a typed remedy instead of accepting a mount whose updates cannot
commit. This condition selects Solid's reactive runtime; it does not add a DOM
or transfer terminal ownership to the adapter.
