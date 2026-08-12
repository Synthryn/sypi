# Extensions

This file previously contained the SDK reference for the legacy ad-hoc
extension model: bare `~/.sypi/extensions/*.ts` files, `sypi.registerTool()`
from the package root barrel, and `-e ./path.ts` quick tests. That model is
retired. A bare file without an owning `package.json` is refused by the
extension-API range gate before its module is imported, and extension packages
must import from the documented `@synthryn/sypi-coding-agent/extension-api`
entrypoints - never the package root or the repository `core/` tree.

The unified extension system lives in
[`extension architecture`](../../../site/docs/build/extension-architecture.md): the package
format, the core/optional split, the loader and install chain, the catalog
contract, how to add an extension, and the migration status of the legacy
trees. The machine-checkable contract is
[`spec/extension-api.md`](../../../spec/extension-api.md).

The old runtime seams this document described are not deleted yet, but they are
development-only, not user configuration: `~/.sypi/extensions/` and
`.sypi/extensions/` auto-discovery still load in `extensions/loader.ts`, and
`-e ./path.ts` still resolves a temporary source - and both still pass the
owning-package compatibility gate. `/reload` remains the reload surface. Write
new extensions as packages, per the unified doc.
