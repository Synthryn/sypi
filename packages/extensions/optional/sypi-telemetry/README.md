# @synthryn/sypi-telemetry

Optional durable local run metrics for SyPi. It records session, turn, tool-call, provider-request, and usage totals in `~/.sypi/telemetry/telemetry.db`, emits a display-only run summary, and never sends network traffic or affects a turn when SQLite is unavailable. It needs no account, API key, token, password, `git`, or external service; installation needs `npm`, while recording uses Node.js 22.5 or newer's built-in SQLite support. Catalog consent declares those requirements before any install write.
