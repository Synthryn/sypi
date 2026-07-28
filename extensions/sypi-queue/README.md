# jardopi-queue

A type-while-working queue, built the jardopi way with a two-lane steer. While the agent is streaming you can keep typing, and an armed queue captures that input into two FIFO lanes instead of the host's native queue:

- **steer / interrupt** — lands at the next **tool boundary** (`tool_result`), between a tool finishing and the next LLM call, mid-run and without killing the turn. `turn_end` and `agent_settled` are fail-safe flushes so a turn that ends with no further tools still drains promptly.
- **follow-up / queue** — waits until the whole run settles (`agent_settled`).

A **flush watchdog** backstops both lanes: if a wedged stream never emits a boundary event, captured input is force-flushed after `queue.watchdogMs` (default 2 minutes, tunable per profile) — the queue can never eat input permanently.

**Picking a lane.** A bare line takes the default lane, set per profile via `queue.defaultLane` (`"steer"` or `"followUp"`; default `"steer"`). Override any single line inline: a leading `>>` forces the follow-up (queue) lane, a leading `<<` forces the steer (interrupt) lane — either lane is one keystroke away regardless of the default, and there is no new command (the default is a profile setting, per jardopi's convention).

Delivery is **fail-closed** through the shared `jardopi-core` helper — a message the host never confirms is re-prepended to its lane and surfaced, never silently dropped. Manage it with one command: `/q` lists queued input, `/q on`/`/q off` arms/disarms (default **off**, since it intercepts input), `/q clear` empties both lanes, and `/q cancel <n>` drops the nth item. Only sanctioned Pi APIs are used — the input-event seam, `sendUserMessage`, the `tool_result` hook, and the status pill — with **no** editor-instance monkeypatching or ANSI frame extraction (a deliberate host-drift guard). Lane depths show in the status pill; lane contents live in memory only, while the armed flag is the active profile's `queue.enabled` setting — `/q on|off` is just a fast toggle that writes it (a legacy `jardopi/queue/state.json` flag from older versions is honored once and folded into the profile on session start, never clobbering a hand-set value). (L1 core-only, L2 one command, L3 zero in-repo state.)
