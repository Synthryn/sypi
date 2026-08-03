# Package gate policy

`npm run lint` and `npm run format:check` cover every package subtree. The
five inherited roots that previously had a permanent upstream-comparison
exclusion were absorbed into the gate on 2026-08-03: their source is now
formatted and linted like every other package, so the byte-comparison policy
below no longer applies to the gate. Upstream deltas are still reviewed via
`git diff` against the vendored baseline, but no subtree is exempt from the
repository formatter or linter.

| Package                     | Gate decision        | Reason                                                            |
| --------------------------- | -------------------- | ----------------------------------------------------------------- |
| `packages/agent`            | gate-covered         | absorbed from upstream exclusion 2026-08-03                       |
| `packages/ai`               | gate-covered         | absorbed from upstream exclusion 2026-08-03                       |
| `packages/coding-agent`     | gate-covered         | absorbed from upstream exclusion 2026-08-03                       |
| `packages/server`           | gate-covered         | absorbed from upstream exclusion 2026-08-03                       |
| `packages/tui`              | gate-covered         | absorbed from upstream exclusion 2026-08-03                       |
| `packages/storage`          | gate-covered         | fork-owned sqlite storage was mechanically adopted                |
| `packages/extensions`       | gate-covered         | every optional package is product-owned                           |
| `packages/theme-pack-ember` | gate-covered         | the theme package is product-owned                                |

The formatter and linter configuration must not name any package subtree as
an ignore pattern. New product-owned packages belong inside `packages` and
are therefore gate-covered automatically. Do not add a blanket `packages`
ignore.
