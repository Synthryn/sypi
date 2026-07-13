# jardopi-bash-timeout

Cheap bash timeout policy (PLAN ext #17). A `tool_call` hook that gives every bash call a default timeout (120s) when it specifies none, and caps any over-long timeout at a hard maximum (600s) so a runaway command cannot hang the session. The policy is a pure `applyTimeout` function; no tool, no core deps, no state. Done: a long-running command is bounded at the cap.
