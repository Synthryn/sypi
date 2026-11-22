# Official package release candidates (dry run)

First-party optional packages live in `plugins/<id>` and are built into reproducible,
catalog-pinned archives by `node scripts/catalog.mjs`. They are independent of the core
artifact: the packed `sypi` package ships `dist` and `README.md` only, and contains no
optional package code or dependency.

```
pnpm run build
node scripts/catalog.mjs                       # archives in .cache/catalog
node scripts/plugin-release.mjs --dry-run      # one bundle per package (or --package <id>)
node scripts/plugin-release.mjs --check-closure
```

`--dry-run` writes `.cache/plugin-release/<id>-<version>/` containing the archive,
`release.json` (artifact digest, manifest digest, source pin, `unsigned` provenance label,
full-user-access disclosure with requested capabilities, platforms, runtimes, package and npm
runtime dependencies, install lifecycle scripts = none, impact, SDK compatibility),
`compat-fixture.json` (identity, entry, commands, tools and capabilities a host can check
without running the package), `SHA256SUMS` and the package README for authors. It refuses an
archive whose bytes or manifest differ from the catalog pin and any package whose
`package.json` declares an install lifecycle script. Every bundle is marked `channel: dry-run`,
`published: false`.

`--check-closure` fails if the root package depends on an optional package, ships `plugins/`,
or if the built `dist/` contains optional package content (`dist/plugins/<id>/…` or a package
archive), whether or not the package's command is enabled.

There is no publish mode. Publishing waits for explicit owner authorization and a final
license/provenance review. The community metadata index has its own repository,
`Synthryn/sypi-plugin-index`, which the `plugin-index` workflow updates (see
[plugin installation](plugin-installation.md)); creating it needs a token with
`write:organization` scope.
