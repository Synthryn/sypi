# Herdr Integration

SyPi reports its lifecycle to Herdr automatically when it runs in a Herdr-managed pane. There is no SyPi extension or Herdr plugin to install.

Herdr supplies `HERDR_ENV`, `HERDR_PANE_ID`, and `HERDR_SOCKET_PATH` to the pane. SyPi uses those values to send newline-delimited requests to Herdr's local socket. Outside that environment, the integration is inactive and does not try to find or start Herdr.

## Reported states

SyPi reports these semantic states:

- `working` while an agent turn or compaction is active
- `blocked` while the active turn is waiting for a selection, confirmation, input, editor, permission decision, or custom interactive surface
- `idle` only after the turn has fully settled, including retries and queued continuations

SyPi releases its claim on the pane during graceful shutdown. Reports are serialized and pending state changes are coalesced, so a slow local socket does not reorder the visible state.

## Session metadata

Reports identify the agent as `sypi` with source `sypi:core`. When available, SyPi also sends its local session ID or absolute session-file path. This metadata stays on the local Herdr socket; SyPi does not send model credentials, prompts, or response content.

Herdr can display lifecycle reports from arbitrary agents. Native Herdr agent-kind launch commands and automatic session restoration are separate Herdr-managed capabilities; SyPi's status reporting does not depend on them.

## Failure behavior

Herdr remains optional. A missing environment value, unavailable socket, or unsupported environment never blocks SyPi startup or core agent behavior.
