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

## Support boundary

This adapter is **experimental and deferred from the stable v1 family**. The
current evidence is a private conformance surface, not a publication promise:

| Surface                                                        | Current status | Evidence                                           |
| -------------------------------------------------------------- | -------------- | -------------------------------------------------- |
| Scene, semantic, CellFrame, and interaction artifacts          | Experimental   | `test/conformance.test.ts`, `test/adapter.test.ts` |
| Signals, effects, cleanup, update failure, and redacted errors | Experimental   | `test/adapter-boundaries.test.ts`                  |
| Theme, input selection, focus, and viewport forwarding         | Experimental   | `test/conformance.test.ts`                         |
| Terminal bytes, terminal modes, and physical input ownership   | Deferred       | Owned by `@sytui/host-node`, not this adapter      |
| Public package and stable compatibility promise                | Deferred       | Package remains private `0.0.0`                    |

The conformance vector compares every adapter-owned artifact with the
canonical core renderer while exercising a custom glyph, a grapheme-aware
input cursor, semantic focus, and a keyboard/pointer binding. Promotion
requires that vector, clean packed consumers, the declared terminal matrix,
and performance and dogfood gates remain green together.
