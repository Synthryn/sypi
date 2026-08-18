# @sytui/vue

The Vue adapter uses Vue's documented custom renderer seam to render terminal
primitives into a private bounded host tree. A completed Vue commit becomes one
complete SyTUI scene transaction; Vue lifecycle, reactivity, effects, refs,
errors, context, and callbacks remain inside the adapter.

The adapter supports the `@sytui/jsx` terminal primitive names and the
framework-neutral `projectElement` scene projection. It does not provide a DOM
shim, terminal writer, physical terminal route, or Vue nodes in the SyTUI
contract.
