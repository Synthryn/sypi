# Statusline

`jardopi-statusline` is a self-refreshing footer HUD (1s tick) that replaces
Pi's built-in footer; always on, no commands.

- **Line 1**: model, effort, context %, session token counts, cache-hit %,
  cost (API-billed turns only), tokens/sec, CPU/MEM bars.
- **Line 2**: directory, profile, active agent (when one is selected via
  `/agents`), git branch/diff stats, session elapsed, active goal, then one
  bar-row per authed provider showing subscription usage.

A warnings row appears only when `/fuckit` or `/ultracode` is on. Ships the
`maple` theme (dark-only), installed automatically on first run.
