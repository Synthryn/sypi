# Debugger

Debug a program from SyPi through the Debug Adapter Protocol: set breakpoints, run to a stop, step, read the stack and variables, evaluate expressions.

- **Tools**: `debug.launch`, `debug.attach`, `debug.breakpoints`, `debug.continue`, `debug.step`, `debug.pause`, `debug.stack`, `debug.variables`, `debug.threads`, `debug.output`, `debug.evaluate`, `debug.stop`, `debug.terminate`.
- **`/debug` panel**: session state, the call stack when stopped, the breakpoints (with a Clear button each), the program's recent output and Continue / Step / Pause / Stop buttons. The panel follows the tool calls while it is open.

Nothing is downloaded. These adapters are known; the native ones must already be installed and are found on `PATH`:

| Adapter    | What runs                                                                                                                           | Needs                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `node`     | An adapter built into this package, driving the V8 inspector of the Node that runs the plugin (or `node` from the package settings) | nothing else                                                          |
| `python`   | `python3 -m debugpy.adapter`                                                                                                        | `python3` with `debugpy` installed (`python3 -m pip install debugpy`) |
| `lldb-dap` | `lldb-dap` (or `lldb-vscode`); C, C++, Rust, Swift, Zig                                                                             | LLVM or the Xcode command line tools                                  |
| `gdb`      | `gdb --interpreter=dap`                                                                                                             | gdb 14 or newer                                                       |
| `dlv`      | `dlv dap`; Go                                                                                                                       | Delve (`go install github.com/go-delve/delve/cmd/dlv@latest`)         |
| `rdbg`     | `rdbg --open --command -- ruby <program>`; Ruby                                                                                     | `gem install debug`                                                   |

A missing adapter is named in the call's result and in the panel, with how to install it. The adapter is picked from the program's extension (`.py` Python, `.c`/`.cpp`/`.rs` lldb-dap, `.go` dlv, `.rb` rdbg, anything else Node.js) unless `adapter` is given. js-debug is not used: it opens a second DAP session per Node target, which this client does not offer.

### Your own adapters

`.sypi/dap.json` in the workspace defines more, or replaces a built-in of the same name:

```json
{
  "my-gdb": {
    "command": "gdb",
    "args": ["--interpreter=dap"],
    "launch": { "stopAtBeginningOfMainSubprogram": true },
    "attach": {}
  }
}
```

`command` is looked up on `PATH` (a path with `/` is relative to the workspace), `args` are its arguments, `launch` and `attach` are default request fields merged under the call's own (`program`, `args`, `cwd`, `env`, `stopOnEntry`; `host`/`port` or `pid`). Set `"listen": true` for an adapter that serves DAP on a TCP port it announces (`listening at HOST:PORT`) instead of stdio, like `dlv dap`. Then `debug.launch {adapter: "my-gdb", program}`.

## Install

```sh
sypi --plugin install debugger
```

Or open `/plugins` in a session, choose **Debugger**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Consent

A launched program runs with your full OS access, and `debug.evaluate` runs code inside it, so `debug.launch`, `debug.attach`, `debug.breakpoints` (conditions and log messages run inside the program), `debug.evaluate` and `debug.terminate` ask on every call and the approval shows the program, process, expression or the kill. `debug.stack` and `debug.variables` only read. Sessions end with the runtime: the adapter and the program are stopped when the plugin exits or the runtime closes.

## Flow

1. `debug.breakpoints` `{action: "set", file, line, condition?, hitCondition?, logMessage?}`, or `{action: "set", function, condition?, hitCondition?}` for a function breakpoint (kept until the program starts; reported as `waiting for launch`). An adapter that lacks hit conditions or function breakpoints says so in the status column. While a program is stopped, `{action: "watchInfo" | "watch" | "unwatch", name, variablesReference? | frameId?, access?}` inspects, sets and removes data breakpoints (watchpoints); adapters that do not advertise them refuse with a clear message. Watchpoints end with the run.
2. `debug.launch` `{program, args?, cwd?, env?, stopOnEntry?}` starts a program. `debug.attach` `{port, host?}` joins a process that already runs with an inspector or debugpy listening; `lldb-dap`, `gdb`, `dlv` and custom adapters attach to a running process with `{pid}` (`debug.launch {mode: "attach", …}` still works). The call waits up to `timeoutSeconds` for the first stop or the end and returns the stack, the source around the stop and the program's output.
3. `debug.continue`, `debug.step {kind}`, `debug.pause` do the same wait after the move.
4. `debug.stack`, `debug.variables {frameId?, scope?, variablesReference?, depth?}`, `debug.evaluate {expression}` (in the top frame, or the global scope when that frame is inside Node.js). Ids (`frameId`, `variablesReference`) are valid until the program resumes.
5. `debug.threads` lists the program's threads; `debug.output {maxChars?}` returns buffered program output (the rest stays for the next call).
6. `debug.stop` ends the session: it stops a launched program and detaches from an attached one, leaving it running. `debug.terminate` ends the session and kills the program even when it was only attached to.

Results are tables (`columns`, `rows`) with `summary`, `text` (source excerpt and program output), `state` (`idle`, `running`, `stopped`, `terminated`) and `truncated`.

## Settings

All optional: `node`, `python` (interpreter paths), `timeoutSeconds` (default wait, 8), `maxTimeoutSeconds` (60), `maxOutputBytes` (4000), `maxRows` (50), `maxChildren` (10, children of a nested variable), `contextLines` (2, source lines around a stop), `justMyCode` (true, Python), `hideInternalFrames` (true, leaves Node.js internals out of stack tables).
