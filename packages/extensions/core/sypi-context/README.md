# sypi-context

`/tokens` reports what is **using** context now and what is **saving** it over
time (`/context` remains an alias). Six views share one package-owned centered
board. `v` cycles the views:

- **composition** - accounts for each context-window item. It renders a
  proportional map, dotted-leader legend, and Enter-opened content preview.
  `measure.ts` carves the system prompt using host-owned markers for the base
  prompt, appended prompt, context files, skills, tool snippets and
  definitions, and extension additions after the footer. `usage.ts` splits
  tools into system, custom, and MCP groups. It splits messages into user text,
  agent text, agent thinking, agent tool calls, and per-tool output children.
  Totals are the chars/4 sum of their parts. The header also shows
  `ctx.getContextUsage` verbatim, so any difference remains visible.
  `AgentSession` owns the immutable final-prompt and provider-bound message
  snapshot. Command contexts can re-carve current prompt options.
- **spend** - ranks per-turn cost, folded at user-message boundaries, and
  per-subagent cost from `sypi.subagents.complete` entries. Subscription turns
  bill $0.
- **audit** - reports the standing token cost for each MCP server's tool
  schemas. It groups `<server>__<tool>` and `mcp__<server>__<tool>` names and
  sums them as chars/4.
- **savings** - combines the **rtk** lifetime `rtk gain -f json` tally,
  **compaction** tool-result truncation measured from `[N chars truncated]`
  transcript markers, and **toolresult** condenser savings measured from each
  `[sypi: ...]` stash marker and the stashed original size. `inclean` and
  `slop` remain unmeasured because they keep no post-hoc signal.
- **metered** - reports non-zeroed dollars for turns handled by paid providers,
  grouped by provider and model. It is the inverse of core `sessionCost`'s
  OAuth-zeroing.
- **routing** - reports provider and model token distribution, cache reads,
  cache writes, and persisted retry outcomes.
- **history** - shows a bounded daily trend across recently saved sibling
  sessions using content-free token and retry ledger entries.

`/tokens spend|audit|savings|metered|routing|history` fast-paths straight to a view; non-UI/subagent contexts get the full text readout. One `op:`-param tool (`context_report`, `op: composition | spend | audit | savings | metered | routing | history`) exposes the same data to the model with a collapsed/expanded render. The session-token math (`sessionTotals`/`sessionCost`/`assistantUsageMessage`) shared with the statusline lives in coding-agent core under the second-consumer rule.

The runtime imports only the public coding-agent package. Peer savings signals are never hard dependencies: transcript markers are read locally, and the optional `rtk gain` command has a four-second bound and degrades to an unmeasured row when the binary or command is unavailable. One tool owns all behavior through `op:`. The extension writes no state, and every host seam is injected through `getDeps` so tests never touch a live session.
