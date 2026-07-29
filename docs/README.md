# sypi docs

The user-facing docs — installation, profiles, permissions, subagents,
extension reference, and everything else — moved to the published docs
site: **[jardo5.github.io/sypi](https://jardo5.github.io/sypi/)**
(built from `site/`, deployed by `.github/workflows/docs.yml`).

These files stay here, outside the site, because they're contributor-facing
rather than user-facing:

- [`command-bar.md`](./command-bar.md) - what earns a user-facing command
  versus an agent tool, a profile field, or nothing, and the budget the command
  count is held to. Enumerated in `tooling/commands/registry.json` and enforced
  by `npm run commands`.
- [`extensions-map.md`](./extensions-map.md) - per-extension core-module and
  runtime-dependency table, plus the UI kit and board-mounting conventions
  extension authors build against. Cross-referenced by
  [`../AGENTS.md`](../AGENTS.md).
- [`motion.md`](./motion.md) - what may animate, where, for how long, and why,
  plus the still form every animation owes a user who has switched motion off.
  The registry it describes lives in `core/tui/motion.ts`.
- [`philosophy.md`](./philosophy.md) - a hand-authored draft on why sypi
  exists. Marked do-not-polish by its author; left as-is.

For the design laws and repo-wide rules, see [`../AGENTS.md`](../AGENTS.md).
