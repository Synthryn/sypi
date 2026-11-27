# Debugger (debugger)

Debug a program from SyPi through the Debug Adapter Protocol: set breakpoints, run to a stop, step, read the stack and variables, evaluate expressions.

- **Tools**: `debug.launch`, `debug.breakpoints`, `debug.continue`, `debug.step`, `debug.pause`, `debug.stack`, `debug.variables`, `debug.evaluate`, `debug.stop`.
- **`/debug` panel**: session state, the call stack when stopped, the breakpoints (with a Clear button each), the program's recent output and Continue / Step / Pause / Stop buttons. The panel follows the tool calls while it is open.

Nothing is downloaded. Two adapters are known:

| Adapter  | What runs                                                                                                                           | Needs                                                                 |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `node`   | An adapter built into this package, driving the V8 inspector of the Node that runs the plugin (or `node` from the package settings) | nothing else                                                          |
| `python` | `python3 -m debugpy.adapter`                                                                                                        | `python3` with `debugpy` installed (`python3 -m pip install debugpy`) |

A missing interpreter or debugpy is explained in the call's result and in the panel; the adapter is picked from the program's extension (`.py` is Python) unless `adapter` is given. js-debug is not used: it opens a second DAP session per Node target, which this client does not offer.

## Consent

A launched program runs with your full OS access, and `debug.evaluate` runs code inside it, so `debug.launch` and `debug.evaluate` ask on every call and the approval shows the program, arguments or expression. `debug.stack` and `debug.variables` only read. Sessions end with the runtime: the adapter and the program are stopped when the plugin exits or the runtime closes.

## Flow

1. `debug.breakpoints` `{action: "set", file, line, condition?, logMessage?}` (kept until the program starts; reported as `waiting for launch`).
2. `debug.launch` `{program, args?, cwd?, env?, stopOnEntry?}` or `{mode: "attach", port}`. The call waits up to `timeoutSeconds` for the first stop or the end and returns the stack, the source around the stop and the program's output.
3. `debug.continue`, `debug.step {kind}`, `debug.pause` do the same wait after the move.
4. `debug.stack`, `debug.variables {frameId?, scope?, variablesReference?, depth?}`, `debug.evaluate {expression}`. Ids (`frameId`, `variablesReference`) are valid until the program resumes.
5. `debug.stop` ends the session.

Results are tables (`columns`, `rows`) with `summary`, `text` (source excerpt and program output), `state` (`idle`, `running`, `stopped`, `terminated`) and `truncated`.

## Settings

All optional: `node`, `python` (interpreter paths), `timeoutSeconds` (default wait, 8), `maxTimeoutSeconds` (60), `maxOutputBytes` (4000), `maxRows` (50), `maxChildren` (10, children of a nested variable), `contextLines` (2, source lines around a stop), `justMyCode` (true, Python), `hideInternalFrames` (true, leaves Node.js internals out of stack tables).
