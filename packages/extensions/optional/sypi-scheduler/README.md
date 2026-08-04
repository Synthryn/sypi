# @synthryn/sypi-scheduler

Optional SyPi extension for persistent prompt schedules.

The `schedule` tool can add, list, remove, or immediately run cron, interval,
and one-time schedules. The `/schedule` command opens the interactive schedule
board. Due schedules inject a user message into the current session; normal
permission policy still governs any resulting action.

Schedules and the single-runner lease are stored under
`~/.sypi/scheduler/`. Only the process holding the lease fires due work, and a
stale or dead-process lease can be recovered by another live session.
