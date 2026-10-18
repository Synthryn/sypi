# Message submission shortcuts

The `sypi` command accepts either `--submit-key enter` or
`--submit-key control-enter` when launching the UI. When omitted, Enter is the
submission key.

```sh
sypi --state-directory /path/to/private-state --workspace /path/to/project
sypi --state-directory /path/to/private-state --workspace /path/to/project --submit-key control-enter
```

The state directory must be pre-created with mode `0700` outside the workspace.
The same option applies when attaching to an existing private runtime.

With the default `enter` setting, Enter submits and Ctrl+Enter remains a
compatible submit shortcut. With `control-enter`, Enter inserts a newline and
Ctrl+Enter submits. Shift+Enter inserts a newline in either mode.

The shortcut applies while the message editor is focused. Pointer activation and
normal focused-button activation of **Send** remain available. Pasting or
expanding and collapsing a long draft never submits it. The choice is local to
that UI launch; it does not persist to profiles or change later launches.
