# Extension example source

These runnable sources back the [extension examples guide](../extension-examples.md).
Load one from a source checkout with `sypi --extension site/docs/extend/extension-examples/hello.ts`.

## Shared TUI

[`shared-tui-board.ts`](shared-tui-board.ts) is the canonical small board
example. It composes `BoardShell` and `ListDetail`, uses a host theme factory,
and preserves keyboard, pointer, cancellation, legends, and responsive layout.
The component chooser and interaction contract are documented in the [shared
TUI component library](../extension-api.md#shared-tui-component-library).

The `ext-template/` directory is copied into newly scaffolded extensions; its
README, license, notices, and test files must remain beside the template.
