# Authoring extensions

Extensions are independently installable optional packages. Use them for
behavior a person can choose to add; required product behavior belongs in the
owning product package.

This guide explains the public package contract. The normative source is the
[extension API specification](https://github.com/jardo5/sypi/blob/master/spec/extension-api.md).
If this guide and the specification differ, the specification wins.

## Start with a package

Create a package with an entry module, a short README, and a test that loads the
entry through a mock extension host. The package, not the product manifest,
declares its entry points and compatibility range.

```text
sypi-tally/
  package.json
  src/index.ts
  README.md
  test.ts
```

Use the public SDK subpath only:

```ts
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";

export default function tally(_api: ExtensionAPI): void {
  // Register the package's capabilities through the public extension API.
}
```

Do not import repository-root modules, internal coding-agent paths, sibling
extensions, or unexported package files. A package that needs a capability not
present in the public SDK must wait for that capability to be documented and
exported; copying product behavior into the package creates an incompatible
private dependency.

## Declare compatibility

The `sypi` object in the package manifest owns extension metadata. It declares
the extension API range and package-relative entry modules.

```json
{
  "name": "@example/sypi-tally",
  "version": "0.1.0",
  "type": "module",
  "peerDependencies": {
    "@synthryn/sypi-coding-agent": "^0.2.0"
  },
  "sypi": {
    "extensionApi": ">=0.1 <1.0",
    "extensions": ["./dist/index.js"]
  }
}
```

`extensionApi` is a space-separated set of `major.minor` comparators. The
running extension API must satisfy every comparator. For example, `0.1` means
exactly `0.1`, while `>=0.1 <1.0` accepts compatible provisional lines below
`1.0`.

The loader reads the nearest owning package manifest. A missing, malformed, or
incompatible declaration is refused before the module is imported. There is no
fallback to a parent workspace or product manifest.

## Keep product metadata separate

Only the product package declares its state root. Its `sypi` object is distinct
from an optional package declaration and cannot contain extension entries:

```json
{
  "sypi": {
    "stateDir": ".sypi"
  }
}
```

Do not use `pi`, `piConfig`, or `sypiConfig`. These inherited manifest fields
are rejected rather than treated as compatibility aliases.

## Keep package state scoped

Use documented extension context and SDK facilities for session or product
state. Do not write to the repository, infer a state path from the current
directory, or read another package's files. Product state belongs under the
configured sypi state root; project overrides are available only where trust is
explicit.

If an extension needs credentials, an account, an API key, a token, or an
external program, state that in its README and package metadata before a person
installs it. Installation must disclose those requirements and obtain consent
before it writes anything.

## Test the package

Test the entry with a deterministic mock host. Cover the capabilities it
registers, its failure messages, and its state boundaries. A package that
shells out also needs a hermetic command smoke test with injected executable,
environment, and clock boundaries.

Keep the README to one useful paragraph: what the package adds, what external
requirements it has, and how a person can verify it is working. Do not promise
private product APIs or installation behavior outside this contract.

## Installation and removal

Installation records an optional package source in product-owned state; it does
not edit a repository or the product manifest. An index entry may provide a
canonical name, immutable source, integrity value, and API range. A direct
remote source is fetched or persisted only after explicit materialization
consent.

Removal reverses that optional-package selection. It cannot remove required
product behavior. A package becomes available on the next load, where its
manifest range is checked again.

## Versioning

The extension API has its own `major.minor` line. A compatible contract change
advances the minor line; a breaking one advances the major line. Package authors
should declare the range they test, update it deliberately, and test each
supported line. The running value is exported as `EXTENSION_API_VERSION` from
`@synthryn/sypi-coding-agent/extension-api`.

For a built-in model provider, see [Authoring providers](authoring-providers.md).
Optional extensions cannot declare provider identities or OAuth flows.
