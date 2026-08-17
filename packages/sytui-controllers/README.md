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
