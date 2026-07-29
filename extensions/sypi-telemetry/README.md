# sypi-telemetry

Durable, queryable metrics over time, complementing the live-only statusline/usage
displays. Four passive hooks (`agent_start`/`agent_settled` for runs, `turn_start`/
`turn_end` for turns, cost/tokens pulled via `core/session-usage`'s
`assistantUsageMessage`, `tool_execution_start`/`tool_execution_end` for tool
calls, and `before_provider_request`/`after_provider_response` for provider
requests) write cost and latency into a SQLite database at
`~/.pi/agent/sypi/telemetry/telemetry.db` via `core/sqlite`'s runtime-neutral
handle (the same zero-dependency approach `sypi-memory` uses, so no runtime
dependency is added and compiled binaries work too). Every insert fails open:
if no SQLite driver is available the hooks still fire and simply write
nothing, so telemetry can never break a turn. Growth is bounded by a row-cap prune (`store.ts`'s
`MAX_RUNS`/`MAX_TURNS`/`MAX_TOOL_CALLS`/`MAX_PROVIDER_REQUESTS`) swept once per
`session_start`. There is **no** model-facing tool or new command, so zero tokens
are added to the model surface. The one optional UI surface is display-only: when a
run settles, a small run-summary card is appended via `pi.appendEntry` (a
custom entry, so it never re-enters LLM context on later turns).

## Reading the data

There is no query tool. The database plus these recipes are the read path.
Open it directly with the `sqlite3` CLI (or any SQLite client):

```bash
sqlite3 ~/.pi/agent/sypi/telemetry/telemetry.db
```

```sql
-- Last 20 runs: cost, tokens, turn/tool counts, wall-clock duration.
select run_id, datetime(started_at / 1000, 'unixepoch') as started,
       (ended_at - started_at) / 1000.0 as duration_s,
       turn_count, tool_call_count, cost_usd, input_tokens, output_tokens
from runs order by started_at desc limit 20;

-- Total cost per day.
select date(started_at / 1000, 'unixepoch') as day, sum(cost_usd) as usd
from runs group by day order by day desc;

-- Slowest tool calls.
select tool_name, tool_call_id, latency_ms, is_error
from tool_calls order by latency_ms desc limit 20;

-- Provider-request latency percentile eyeball (p50-ish via median trick).
select provider, model, avg(latency_ms), max(latency_ms), count(*)
from provider_requests group by provider, model;
```

To export a table to CSV for a spreadsheet:

```bash
sqlite3 -header -csv ~/.pi/agent/sypi/telemetry/telemetry.db \
  "select * from runs order by started_at desc" > runs.csv
```
