# @sytui/ui

Owns the replaceable SyTUI component library. The browser-familiar primitives
`Stack`, `Sidebar`, `Navbar`, `Panel`, `Text`, `Input`, `Focusable`, and `Button`
compose ordinary `@sytui/jsx` elements and remain replaceable by third-party
libraries.

`Button` and `Input` set focusable semantics and ship equal keyboard/pointer
bindings by default. Pass `bindings` to replace those routes with application
commands; the public scene projector keeps the resulting IDs and semantics
portable across terminal hosts.
