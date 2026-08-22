# @sytui/react

Experimental React custom renderer for SyTUI. This package is private, remains
outside the supported v1 surface, and is compatible only with React `19.2.8`
paired with `react-reconciler` `0.33.0`.

The adapter renders to an in-memory SyTUI primitive tree. It does not emulate a
DOM, write terminal bytes, own terminal modes, or expose reconciler internals to
the SyTUI kernel. Applications supply a semantic projector so React lifecycle
work and semantic scene admission remain separate.

Mount options and live context updates carry the typed `StyleEnvironment` to the
projector alongside viewport and focus state. The projector remains responsible
for applying that environment to its semantic projection; this adapter does not
own terminal capability detection or styling policy.

Do not publish this package as stable until arbitrary-host, no-DOM-shim,
cross-adapter equality, lifecycle, and compatibility gates remain green across
the release matrix.

## Support boundary

This adapter is **experimental and deferred from the stable v1 family**. The
current evidence is a private conformance surface, not a publication promise:

| Surface                                                      | Current status | Evidence                                           |
| ------------------------------------------------------------ | -------------- | -------------------------------------------------- |
| Scene, semantic, CellFrame, and interaction artifacts        | Experimental   | `test/conformance.test.ts`, `test/adapter.test.ts` |
| Lifecycle, cleanup, update failure, and redacted errors      | Experimental   | `test/adapter-boundaries.test.ts`                  |
| Theme, input selection, focus, and viewport forwarding       | Experimental   | `test/conformance.test.ts`                         |
| Terminal bytes, terminal modes, and physical input ownership | Deferred       | Owned by `@sytui/host-node`, not this adapter      |
| Public package and stable compatibility promise              | Deferred       | Package remains private `0.0.0`                    |

The conformance vector compares every adapter-owned artifact with the
canonical core renderer while exercising a custom glyph, a grapheme-aware
input cursor, semantic focus, and a keyboard/pointer binding. Promotion
requires that vector, clean packed consumers, the declared terminal matrix,
and performance and dogfood gates remain green together.
