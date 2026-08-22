# @sytui/controllers

Owns framework-neutral state machines, commands, focus controllers, and other
headless interaction logic. Keyboard and pointer input must converge on the
same semantic command path.

The initial exports are `SelectionController`, `TabsController`,
`ListController`, `MenuController`, `TableController`, `DialogController`,
`TextInputController`, and `VirtualizationController`. Each controller has a
bounded immutable snapshot, typed failures, subscriptions, and idempotent
cleanup. Keyboard, pointer, and programmatic input normalize to stable
semantic command IDs; controllers never read terminal handles or render cells.

`TextInputController` caches immutable UTF-16 grapheme boundaries. Cursor
movement uses binary search, while insertion and deletion re-segment only the
smallest neighborhood whose Unicode context can have changed, widening that
neighborhood when a ZWJ, combining, regional-indicator, or Indic sequence
requires more context. The returned text is still rebuilt as a string, so
callers should keep `maxLength` appropriate for their editor surface.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
