# jardopi docs

The user-facing docs — installation, profiles, permissions, subagents,
extension reference, and everything else — moved to the published docs
site: **[jardo5.github.io/jardopi](https://jardo5.github.io/jardopi/)**
(built from `site/`, deployed by `.github/workflows/docs.yml`).

Two files stay here, outside the site, because they're contributor-facing
rather than user-facing:

- [`extensions-map.md`](./extensions-map.md) - per-extension core-module and
  runtime-dependency table, plus the UI kit and board-mounting conventions
  extension authors build against. Cross-referenced by
  [`../AGENTS.md`](../AGENTS.md).
- [`philosophy.md`](./philosophy.md) - a hand-authored draft on why jardopi
  exists. Marked do-not-polish by its author; left as-is.

For the design laws and repo-wide rules, see [`../AGENTS.md`](../AGENTS.md).
