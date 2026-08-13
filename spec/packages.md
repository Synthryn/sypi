# Published packages

Status: provisional.

What a downstream consumer installs from the registry: package names, entry
points, and the versioning rule that ties them together.

## 1. Versioning

Every publishable package in this repository carries the same version as
the product. There is no independent per-package version line. A consumer
reading a version number learns which spec set every package in the set
implements, without cross-referencing a compatibility table.

Internal dependencies between these packages are pinned exactly. No range
operator. A range would let a resolver assemble a set spanning two spec
sets, which is precisely what lockstep versioning exists to prevent.

Private packages are not published and stay at `0.0.0`. A private package
carrying a real-looking version invites someone to depend on it.

The root workspace package is private and is not published; its version is
the product version and is the number the spec set is checked against.

## 2. Published set

| Package                              | Entry points                                                     | Binary    |
| ------------------------------------ | ---------------------------------------------------------------- | --------- |
| `@synthryn/sypi-ask`                 | `.`                                                              | -         |
| `@synthryn/sypi-doctor`              | `.`                                                              | -         |
| `@synthryn/sypi-editor`              | `.`                                                              | -         |
| `@synthryn/sypi-ext`                 | `.`                                                              | -         |
| `@synthryn/sypi-mcp`                 | `.`                                                              | -         |
| `@synthryn/sypi-memory`              | `.`                                                              | -         |
| `@synthryn/sypi-mysql`               | `.`                                                              | -         |
| `@synthryn/sypi-permissions`         | `.`                                                              | -         |
| `@synthryn/sypi-report`              | `.`                                                              | -         |
| `@synthryn/sypi-rtk`                 | `.`                                                              | -         |
| `@synthryn/sypi-sandbox`             | `.`                                                              | -         |
| `@synthryn/sypi-sessions`            | `.`                                                              | -         |
| `@synthryn/sypi-skills`              | `.`                                                              | -         |
| `@synthryn/sypi-subagents`           | `.`                                                              | -         |
| `@synthryn/sypi-theme`               | `.`                                                              | -         |
| `@synthryn/sypi-web`                 | `.`                                                              | -         |
| `@synthryn/sypi-agent-core`          | `.`, `./node`, `./package.json`                                  | -         |
| `@synthryn/sypi-ast-edit`            | `.`                                                              | -         |
| `@synthryn/sypi-atlassian`           | `.`                                                              | -         |
| `@synthryn/sypi-budget`              | `.`                                                              | -         |
| `@synthryn/sypi-caffeinate`          | `.`                                                              | -         |
| `@synthryn/sypi-cd`                  | `.`                                                              | -         |
| `@synthryn/sypi-checkpoint`          | `.`                                                              | -         |
| `@synthryn/sypi-code-intel`          | `.`                                                              | -         |
| `@synthryn/sypi-codegraph`           | `.`                                                              | -         |
| `@synthryn/sypi-compaction`          | `.`                                                              | -         |
| `@synthryn/sypi-context`             | `.`                                                              | -         |
| `@synthryn/sypi-ai`                  | `.`, `./compat`, `./providers/*`, `./api/*`, `./oauth`, and more | `sypi-ai` |
| `@synthryn/sypi-coding-agent`        | `.`, `./extension-api`, `./rpc-entry`                            | `sypi`    |
| `@synthryn/sypi-digest`              | `.`                                                              | -         |
| `@synthryn/sypi-discovery`           | `.`                                                              | -         |
| `@synthryn/sypi-drift`               | `.`                                                              | -         |
| `@synthryn/sypi-goal`                | `.`                                                              | -         |
| `@synthryn/sypi-google-oauth`        | `.`                                                              | -         |
| `@synthryn/sypi-hashline`            | `.`                                                              | -         |
| `@synthryn/sypi-loopguard`           | `.`                                                              | -         |
| `@synthryn/sypi-lazygit`             | `.`                                                              | -         |
| `@synthryn/sypi-netpeek`             | `.`                                                              | -         |
| `@synthryn/sypi-notify`              | `.`                                                              | -         |
| `@synthryn/sypi-openrouter`          | `.`                                                              | -         |
| `@synthryn/sypi-osc`                 | `.`                                                              | -         |
| `@synthryn/sypi-playbook`            | `.`                                                              | -         |
| `@synthryn/sypi-plan`                | `.`                                                              | -         |
| `@synthryn/sypi-plumber`             | `.`                                                              | -         |
| `@synthryn/sypi-redact`              | `.`                                                              | -         |
| `@synthryn/sypi-refine`              | `.`                                                              | -         |
| `@synthryn/sypi-remote`              | `.`                                                              | -         |
| `@synthryn/sypi-scratch`             | `.`                                                              | -         |
| `@synthryn/sypi-scheduler`           | `.`                                                              | -         |
| `@synthryn/sypi-scope`               | `.`                                                              | -         |
| `@synthryn/sypi-slashguard`          | `.`                                                              | -         |
| `@synthryn/sypi-slop`                | `.`                                                              | -         |
| `@synthryn/sypi-survey`              | `.`                                                              | -         |
| `@synthryn/sypi-storage-sqlite-node` | `.`                                                              | -         |
| `@synthryn/sypi-swagger`             | `.`                                                              | -         |
| `@synthryn/sypi-verify`              | `.`                                                              | -         |
| `@synthryn/sypi-tracker`             | `.`                                                              | -         |
| `@synthryn/sypi-view`                | `.`                                                              | -         |
| `@synthryn/sypi-tui`                 | `.`, `./components/*`                                            | -         |

Every binary carries this project's name. None is the name of the tree it
was forked from, and none is a bare word like `server` that any other
project could claim, so installing this set alongside that tree's own
binaries collides with nothing.

The subpath export map is the contract. A consumer imports a declared
subpath; anything reachable only by a deep path into the package's internal
file layout is not a contract and may move in a patch.

Public export-map SHA-256: `sha256:6c686a5da714ddd8b2b7e5845a33873291a9731d40b6e294e318e3f8f54eadd3`.

The digest is over the sorted public subpath keys for every package in the
release inventory. It binds manifest export additions and removals to this
normative table, so an export-map change requires a classified packages-spec
revision.

`./extension-api` is the narrow stable SDK for optional packages. It exports
the running extension-API version and extension factory/context types. New
runtime capabilities become available to optionals only through a documented
exported subpath; repository-root or package-internal paths are never part of
that contract.

Removing a package from this table, removing a subpath from an export map,
or removing a binary is breaking. Adding any of them is compatible.

### Provider authentication declarations

An optional package may declare provider factories beside, or instead of,
extension entry points:

```json
{
  "sypi": {
    "extensionApi": ">=0.4 <0.5",
    "providerAuth": [
      {
        "provider": "example",
        "name": "Example",
        "modes": ["api-key", "oauth"],
        "entry": "provider.ts"
      }
    ]
  }
}
```

Each `entry` is one exact package-relative file, not a glob or exclusion. The
host discovers and ownership-checks this metadata before importing code. The
entry's default export is a provider factory. It receives only a frozen copy of
`provider`, `name`, and `modes`; credentials, tokens, stores, profile data, and
extension capabilities are not passed. The returned provider id, display name,
and available authentication modes must match the manifest before registration.

Loaded providers use the normal native-provider registration hook. Credential
storage, locked refresh, login interaction, and request-time auth resolution
remain host-owned through the AI provider contract.

## 3. What this file does not cover

The behavior behind these entry points is inherited work under `packages/`,
a third party's MIT-licensed code, credited in the license file, the
third-party notice file, and the built binary's attribution surface. This
project owns the packaging and versioning of that tree. It does not own or
publish the API shapes inside it as its own contract.

That distinction is the reason this file stops at names, entry points, and
versions. It does not enumerate exported symbols.

## 4. What moves

The package boundaries themselves are owned by the core-absorption work.
Packages may merge, split, or become private as that lands, and section 2's
table changes with them. The lockstep rule and the exact-pin rule in
section 1 are not expected to move. They give the version number
means anything.
