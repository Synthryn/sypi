# jardopi docs

User-facing config/usage docs, as the code actually behaves. `CLAUDE.md` (repo root) is
the build spec — read it for design laws and internals. These pages are the "how do I
use it" companion.

- [`install.md`](./install.md) — installing/updating jardopi as a Pi package, and the
  `~/.pi/agent/jardopi/` storage model.
- [`profiles.md`](./profiles.md) — the profile home base: what a profile gates, `/profile`,
  the `personal` default.
- [`permissions.md`](./permissions.md) — the profiles-only permission model, the global
  catastrophic floor, `/permissions`, `/fuckit`.
- [`agents.md`](./agents.md) — the `/agents` picker, the 14-role roster, background tasks,
  the reviewer contract.
- [`atlassian.md`](./atlassian.md) — Jira/Confluence via zero-config browser OAuth.
- [`extras.md`](./extras.md) — brief usage for skills, effort, memory, statusline, MCP.
- [`extensions-map.md`](./extensions-map.md) — per-extension tier + core-module reference.

For the full extension catalog and design laws, see [`../CLAUDE.md`](../CLAUDE.md).
