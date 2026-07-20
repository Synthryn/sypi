# jardopi docs

User-facing config and usage docs, matching how the code actually behaves. `CLAUDE.md`
(repo root) is the build spec for design laws and internals; these pages are the
"how do I use it" companion.

- [`install.md`](./install.md) - installing/updating jardopi as a Pi package; the
  `~/.pi/agent/jardopi/` storage model.
- [`profiles.md`](./profiles.md) - profiles as the home base: what a profile gates,
  `/profile`, the `personal` default.
- [`permissions.md`](./permissions.md) - the profiles-based permission model, the global
  catastrophic floor, `/permissions`, `/fuckit`.
- [`agents.md`](./agents.md) - the `/agents` picker, the role roster, background subagents,
  the reviewer contract.
- [`atlassian.md`](./atlassian.md) - Jira/Confluence via zero-config browser OAuth.
- [`extras.md`](./extras.md) - brief usage for skills, effort, memory, statusline, MCP.
- [`extensions-map.md`](./extensions-map.md) - per-extension tier and core-module reference.

For the full extension catalog and design laws, see [`../CLAUDE.md`](../CLAUDE.md).
