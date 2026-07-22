# jardopi-scheduler

Schedule a prompt to be injected into the session later — on a recurring cron/interval or a one-off timer — rebuilt the jardopi way from TGYD's `pi-task-scheduler` prior art (croner + a PID lock + `sendUserMessage`), but as **one op-dispatch tool** (L2) with no external dependencies (L7).

**The `schedule` tool** takes an `op`:

- `add` `{kind, expr, prompt}` — register a schedule. `kind` is `cron`, `interval`, or `once`; a malformed `expr` or a `once` already in the past is rejected up front.
- `list` — every schedule with its next/last run and run count.
- `remove` `{id}` — delete one.
- `run-now` `{id}` — inject a schedule's prompt immediately (without waiting for its timer).

**Schedule grammar** (documented subset — no seconds, minute granularity):

- **cron** — a 5-field expression `min hour dom month dow`, local time. Each field supports `*`, a number, a comma list (`1,15,30`), a range (`9-17`), and a step over `*` or a range (`*/15`, `0-30/10`). Ranges: minute 0-59, hour 0-23, day-of-month 1-31, month 1-12, day-of-week 0-6 (0 = Sunday; 7 also Sunday). When **both** day-of-month and day-of-week are restricted, a tick matches if **either** matches (classic cron OR).
- **interval** — `<n><unit>` with unit `s|m|h|d`, e.g. `30m`, `2h`, `45s`, `1d`.
- **once** — an ISO-8601 timestamp, e.g. `2026-08-01T09:00:00Z`.

**Firing only injects the prompt** via `pi.sendUserMessage` (a fresh turn from a command context — `pi`, not `ctx`, is the injection seam). It never auto-executes anything beyond that, so the agent's own permission gate still governs whatever the scheduled (user-authored) prompt asks for. A schedule that came due during downtime fires **once** and reschedules from now — never a catch-up storm; a `once` schedule disables itself after firing.

**Single-runner lock.** Only one pi instance fires schedules at a time: the runner lock (`runner.lock`) carries the holder's pid and a heartbeat, and a candidate takes over when the record is empty, its own, held by a dead pid, or stale past a TTL (90s). So a crashed runner **self-heals** — the next live session's tick reclaims the lock. Other sessions can still add/list/remove; the holder picks up their edits on its next tick (30s).

**`/schedule`** opens a centered board (Convention A) to review a schedule and run or remove it; `/schedule list` (and any headless session) prints the text listing. Adding is the model's job through the tool.

All state is **global** (a schedule fires into whichever session holds the lock, not a project) under `~/.pi/agent/jardopi/scheduler/` — `schedules.json` and `runner.lock`, created lazily (L3). (L1 core-only, L2 one tool, L3 zero in-repo state, L7 dependency-free.)
