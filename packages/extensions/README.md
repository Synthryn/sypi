# Official extension packages

One owning package per extension, in one of two tiers:

- `core/` — 28 packages that ship with the product. The build stages them into
  the product, so a user installs nothing to get them.
- `optional/` — 24 packages a user installs on demand through the catalog.

Each package uses the public extension API, owns its own dependencies and
tests, and stays out of core runtime behavior.

`npm run boundaries` fails the build when a package directory has no owning
`package.json`, when an import escapes its owning directory, when an optional
package deep-imports root core instead of
`@synthryn/sypi-coding-agent/extension-api`, or when an optional package
reaches for the OS keyring or a raw credential-store binding.

## Next

- [`../../docs/extensions-map.md`](../../docs/extensions-map.md) — the tiers,
  the catalog, and the chain that installs and loads an extension.
- [`../../spec/extension-api.md`](../../spec/extension-api.md) — how an
  extension is declared, loaded, and activated.
