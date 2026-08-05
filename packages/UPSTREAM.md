# Package gate policy

`npm run lint` and `npm run format:check` cover every package subtree. The
five inherited roots that previously had a permanent upstream-comparison
exclusion were absorbed into the gate on 2026-08-03: their source is now
formatted and linted like every other package, so the byte-comparison policy
below no longer applies to the gate. Upstream deltas are still reviewed via
`git diff` against the vendored baseline, but no subtree is exempt from the
repository formatter or linter. That baseline diff is not formatting-only:
the absorbed roots also carry fork-owned functional changes — among them the
tui pointer-drag handling, provider OAuth hardening (tool-name
canonicalization, loopback-only callbacks), and server RPC hardening — so
reviewing against the baseline reviews those functional deltas too.

| Package                     | Gate decision | Reason                                             |
| --------------------------- | ------------- | -------------------------------------------------- |
| `packages/agent`            | gate-covered  | absorbed from upstream exclusion 2026-08-03        |
| `packages/ai`               | gate-covered  | absorbed from upstream exclusion 2026-08-03        |
| `packages/coding-agent`     | gate-covered  | absorbed from upstream exclusion 2026-08-03        |
| `packages/server`           | gate-covered  | absorbed from upstream exclusion 2026-08-03        |
| `packages/tui`              | gate-covered  | absorbed from upstream exclusion 2026-08-03        |
| `packages/storage`          | gate-covered  | fork-owned sqlite storage was mechanically adopted |
| `packages/extensions`       | gate-covered  | every optional package is product-owned            |
| `packages/theme-pack-ember` | gate-covered  | the theme package is product-owned                 |

The formatter and linter configuration must not name any package root as an
ignore pattern — neither a `packages/<name>` subtree nor an extension package
root under `packages/extensions/<tier>/`. Narrow sub-path exceptions are
allowed when commented in the config. The current ones are, in
`.oxfmtrc.json`, the export-html mustache templates and vendored minified
assets and the generated provider data, and in `.oxlintrc.json`, the
compiled `packages/extensions/optional/*/runtime` output. New
product-owned packages belong inside
`packages` and are therefore gate-covered automatically. Do not add a
blanket `packages` ignore.
