# Official extension packages

One owning package per extension, in one of two tiers:

- `core/` — 28 packages that ship with the product. The build stages them into
  the product, so a user installs nothing to get them.
- `optional/` — 24 packages a user installs on demand through the catalog.

Each package uses the public extension API, owns its own dependencies and
tests, and stays out of core runtime behavior.

Two authoring styles coexist, both shipped and load-bearing. Packages with a
`build` script (rtk, permissions, plan, web, subagents, and the other
TypeScript packages) commit their `.ts` source and a freshly compiled
`index.js`/`.js` beside it; `npm run check:extensions` rebuilds them and fails
when the committed runtime is stale. The remaining packages (compaction, goal,
hashline, loopguard, notify, osc, redact, scratch, slashguard, stdin, playbook,
scope, telemetry, tracker) have no build script: their committed `index.js` is
hand-maintained plain JS and IS the source of truth — there is no hidden
compiled step, so editing those packages means editing the runtime directly.

`npm run boundaries` fails the build when a package directory has no owning
`package.json`, when an import escapes its owning directory, when an optional
package deep-imports root core instead of
`@synthryn/sypi-coding-agent/extension-api`, or when an optional package
reaches for the OS keyring or a raw credential-store binding.

## Next

- [`../../site/docs/build/extension-architecture.md`](../../site/docs/build/extension-architecture.md) — the tiers,
  the catalog, and the chain that installs and loads an extension.
- [`../../spec/extension-api.md`](../../spec/extension-api.md) — how an
  extension is declared, loaded, and activated.
