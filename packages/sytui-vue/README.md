# @sytui/vue

The Vue adapter uses Vue's documented custom renderer seam to render terminal
primitives into a private bounded host tree. A completed Vue commit becomes one
complete SyTUI scene transaction; Vue lifecycle, reactivity, effects, refs,
errors, context, and callbacks remain inside the adapter.

The adapter supports the `@sytui/jsx` terminal primitive names and the
framework-neutral `projectElement` scene projection. It does not provide a DOM
shim, terminal writer, physical terminal route, or Vue nodes in the SyTUI
contract.

## Support boundary

This adapter is a **private beta candidate, deferred from the stable v1
family**. The current evidence is a private conformance surface, not a public
compatibility promise:

| Surface                                                             | Current status | Evidence                                           |
| ------------------------------------------------------------------- | -------------- | -------------------------------------------------- |
| Scene, semantic, CellFrame, and interaction artifacts               | Beta candidate | `test/conformance.test.ts`, `test/adapter.test.ts` |
| Reactivity, lifecycle, cleanup, update failure, and redacted errors | Beta candidate | `test/adapter-boundaries.test.ts`                  |
| Theme, input selection, focus, and viewport forwarding              | Beta candidate | `test/conformance.test.ts`                         |
| Terminal bytes, terminal modes, and physical input ownership        | Deferred       | Owned by `@sytui/host-node`, not this adapter      |
| Public package and stable compatibility promise                     | Deferred       | Package remains private `0.0.0`                    |

The conformance vector compares every adapter-owned artifact with the
canonical core renderer while exercising a custom glyph, a grapheme-aware
input cursor, semantic focus, and a keyboard/pointer binding. Promotion
requires that vector, clean packed consumers, the declared terminal matrix,
and performance and dogfood gates remain green together.
