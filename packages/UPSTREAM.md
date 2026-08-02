# Package gate policy

`npm run lint` and `npm run format:check` cover every package subtree except
the five inherited roots listed below. The exclusions are deliberate and
permanent for this repository: their source remains byte-comparable with the
upstream project during maintenance review. A behavior change in one of these
roots must keep upstream formatting; it is validated by the package build and
test gates, not reformatted merely to satisfy the repository formatter.

| Package                     | Gate decision        | Reason                                                            |
| --------------------------- | -------------------- | ----------------------------------------------------------------- |
| `packages/agent`            | permanently excluded | upstream lifecycle code is reviewed as a byte diff                |
| `packages/ai`               | permanently excluded | provider and generated-model data are reviewed as upstream deltas |
| `packages/coding-agent`     | permanently excluded | compatibility runtime is reviewed as an upstream delta            |
| `packages/server`           | permanently excluded | server protocol code is retained for upstream comparison          |
| `packages/tui`              | permanently excluded | rendering behavior is retained for upstream comparison            |
| `packages/storage`          | gate-covered         | fork-owned sqlite storage was mechanically adopted                |
| `packages/extensions`       | gate-covered         | every optional package is product-owned                           |
| `packages/theme-pack-ember` | gate-covered         | the theme package is product-owned                                |

The formatter and linter configuration must name exactly the five permanently
excluded roots. New product-owned packages belong outside those roots and are
therefore gate-covered automatically. Do not add a blanket `packages` ignore.
