# Multiplexers

Terminal multiplexers are first-class hosts, not an afterthought. sypi notices
which one it is running inside, knows how each can be driven, and works
identically when none is present.

## Detection

Detection is `core/multiplexer` and reads only the environment the multiplexer
itself injects into its panes - no filesystem probe, no spawned process, so an
empty environment simply means "no multiplexer" and changes nothing else.

| Multiplexer | Detected by                         | Pane id          | Control                                    |
| ----------- | ----------------------------------- | ---------------- | ------------------------------------------ |
| tmux        | `$TMUX`                             | `$TMUX_PANE`     | socket from `$TMUX`, driven with `tmux -S` |
| herdr       | `$HERDR_ENV` / `$HERDR_SOCKET_PATH` | `$HERDR_PANE_ID` | socket at `$HERDR_SOCKET_PATH`, or its CLI |
| cmux        | `$CMUX_WORKSPACE_ID`                | -                | none published                             |

When several layers are nested, every one is reported; the environment cannot
say which is innermost, so the one offering the richest control surface is
preferred.

## What each one offers

**tmux** is the safe default: everywhere, stable for decades, and the right
answer for plain session persistence and ssh. Its server listens on the socket
named in `$TMUX`, so scripts can drive the hosting session with
`tmux -S <socket>`. Two honest caveats: inline images are unreliable enough
under tmux that they are disabled there, and modified keys such as
`shift+enter` need tmux 3.5 with `extended-keys-format csi-u` (older tmux falls
back to `modifyOtherKeys`).

**herdr** is an agent multiplexer: panes are agent-aware (blocked, working,
done at a glance), sessions detach and survive restarts, and a full socket API
creates, splits, reads, and prompts panes and agents - the strongest
socket-driven control of the three. It injects `HERDR_SOCKET_PATH` and pane
coordinates into every pane, and `HERDR_BIN_PATH` names a client that hides
the Unix/Windows socket-transport difference. It is also young and moving
fast; if you want boring, that is tmux.

**cmux** is recognized so terminal-capability handling behaves inside it, but
it publishes no control socket - detection only, no scripted control.

## Without one

Nothing changes. Detection reports nothing, no feature depends on a
multiplexer being present, and no multiplexer is ever launched on your behalf.
