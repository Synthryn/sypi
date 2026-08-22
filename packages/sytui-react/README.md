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
