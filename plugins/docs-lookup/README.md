# Library docs

The plugin gives the model
current documentation for the libraries your workspace uses, at the version you have installed, instead
of what it remembers from training. It has no model calls and no static or conditional prompt text
beyond the tool descriptions.

## Install

```sh
sypi --plugin install docs-lookup
```

Or open `/plugins` in a session, choose **Library docs**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Tools

| Tool           | What it does                                                                                             | Asks |
| -------------- | -------------------------------------------------------------------------------------------------------- | ---- |
| `docs.resolve` | A package's exact installed version, registry and where its docs are; no package lists the dependencies  | no   |
| `docs.search`  | Sections of the package's docs that answer `query`, best first, each with a snippet and an id            | no   |
| `docs.read`    | One section (`section`: id, title or a unique piece of either); none gives the outline; `from` continues | no   |

`package` is a name as the manifest writes it (Python names match the way pip does, a Go module by its
last path element). `ecosystem` (`npm`, `pypi`, `cargo`, `go`) disambiguates. `source` (`auto`, `local`,
`registry`) overrides the setting for one call; `refresh` fetches again instead of using the cache.

## Where documentation comes from

1. **The workspace manifests** (`package.json`, `pyproject.toml`, `requirements*.txt`, `Cargo.toml`,
   `go.mod`, as deep as `manifestDepth`) say which packages are used; `Cargo.lock` and `go.mod` pin
   versions.
2. **Local files first**, no network: `node_modules/<pkg>` (README and type declarations, or the
   `@types` package), a virtualenv's `site-packages` (the distribution's description and the module
   docstrings), the cargo registry source (`$CARGO_HOME`, README and `//!` / `///` docs of `lib.rs`) and
   the Go module cache (`$GOMODCACHE`, README, package comment and exported declarations' comments).
   The installed version is the exact version found there.
3. **Public registries** only when nothing local has docs (or `source` is `registry`): the npm registry
   and its file CDN (README, types), docs.rs, the PyPI JSON description, pkg.go.dev. HTML pages become
   headed text; JSON cut at the response cap still yields the description it contains.

Each document is split into sections (Markdown and reStructuredText headings; declarations of a `.d.ts`,
Rust, Python and Go source), so a search returns a section id and `docs.read` returns only that section.
A long section is returned in pieces of `readChars`.

## Connecting registries

Network access follows the host's consented destinations. Run the palette action **Connect an HTTP
API** once per registry you want: `https://registry.npmjs.org/`, `https://cdn.jsdelivr.net/npm/`,
`https://docs.rs/`, `https://pypi.org/pypi/`, `https://pkg.go.dev/`. Only GET is used; the guided setup
creates the destinations (response cap 32 KB by default, up to 48 KB) and lists them in the package
settings (`destinations`). A request no destination covers is refused with the list of what is
covered. Local sources need none. Nothing is sent but the package name and version in the URL.

Pages larger than the destination's response cap are read up to the cap; the result says so and names
the setting to raise.

## Cache

Registry answers are kept in the package's data folder, a file each: used for `cacheTtlHours`, at most
`cacheMaxEntries` files and `cacheMaxBytes` bytes, the least recently used dropped first. A page larger
than the byte cap is not kept. `refresh: true` and the panel's **Fetch again** skip the cache.

## `/docs`

`/docs [package]` opens a panel: the workspace's dependencies (filterable, with version and local or
registry), a field to look up any package, then for the open package badges (registry, version, source,
cut), a search field with the matches as a table, the sections to choose from, and the section as text
or highlighted code, paged by `panelLines`. Buttons put "ask the model about this section" in the
message and copy the source path (when the client runs package buttons), reload, and close.

## Settings (package settings JSON)

| Setting                                                                  | Default               | What it does                                                     |
| ------------------------------------------------------------------------ | --------------------- | ---------------------------------------------------------------- |
| `source`                                                                 | `auto`                | `auto` local first, `local` only, `registry` only                |
| `readChars`                                                              | 6000                  | Characters one `docs.read` returns (500–12000)                   |
| `searchResults`                                                          | 6                     | Sections a search lists (1–20)                                   |
| `snippetChars`                                                           | 160                   | Length of the snippet around a match (40–400)                    |
| `sectionsShown` / `depsShown` / `panelLines`                             | 30/30/40              | Outline rows, dependency rows, lines of a section in the panel   |
| `manifestDepth`                                                          | 2                     | Folders deep manifests are looked for (0–4)                      |
| `includeTypes`                                                           | true                  | Type declarations, crate/Go source docs and docstrings count too |
| `localFileBytes`                                                         | 262144                | Bytes read from one local file                                   |
| `cacheMaxBytes` / `cacheMaxEntries` / `cacheTtlHours` / `timeoutSeconds` | 2 MB / 200 / 168 / 20 | Cache size, entries, freshness; time one request may take        |

## Tests

Tests run from the repository root with `pnpm test --files plugins/docs-lookup/test/<file>.test.ts`; see CONTRIBUTING.md.
