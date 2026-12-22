# Port manager

The plugin answers "what is
holding port 3000?" without leaving the conversation: the TCP and UDP ports that listen on your machine, the
process behind each, and which of them you started from this workspace. Nothing is downloaded; it reads the
output of the listing commands already on your machine.

## Install

```sh
sypi --plugin install port-manager
```

Or open `/plugins` in a session, choose **Port manager**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                  | What it does                                                                                                                                                                                                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/ports [filter]`        | A panel: counts, a filter box, a table (port, protocol, address, pid, process, user, start time, command) with the workspace's own ports marked and listed first, a picker, and for the chosen port Open in browser, Copy URL, Stop and Force kill. Stop and Force kill wait for **Confirm**. |
| `ports.list` (read-only) | The same table for the model. `filter` keeps rows containing every word, `protocol` picks `tcp` or `udp`, `workspaceOnly` keeps the workspace's own, `limit` caps the rows.                                                                                                                   |
| `ports.free` `{port}`    | Stops whatever listens on a port: SIGTERM, then (with `escalateToKill`, or `force: true` at once) SIGKILL. Asks every call. The result lists each pid with the signal and what became of it, and says whether the port is free now.                                                           |

## How the ports are found

| System | Command (setting `tool`, default `auto`)                               |
| ------ | ---------------------------------------------------------------------- |
| macOS  | `lsof -nP -iTCP -sTCP:LISTEN` and `lsof -nP -iUDP`                     |
| Linux  | `ss -Hlnptu`, else `netstat -lntup`, else `lsof` (the first one found) |

`ps -o pid=,user=,lstart=,args=` gives each process's user, start time and full command line. A port counts as
started from the workspace when its process runs in the workspace folder (`lsof -d cwd`, or `/proc/<pid>/cwd` on
Linux) or, with `matchCommand`, its command line names a path inside it.

Without administrator rights these commands show only your own processes' owners: another user's port is listed
without a pid or command, and it cannot be stopped from here. Windows is not supported.

## Consent

`ports.list` runs under the host's ordinary plugin approval. `ports.free` is marked `everyCall`: each call asks
on its own, offers no saved grant, and the approval shows the port. The plugin refuses (as a result with
`refused: true`, nothing signalled) a port nobody listens on, a process whose owner is not visible, process 1,
and the session's own processes. In the panel the stop buttons first say which process and which signal and wait
for **Confirm** (`confirmPanelActions`, on by default). Before signalling, the plugin lists the ports again and
only signals the same pid still on the same port, because pids are reused.

Open runs the system opener (`open`, `xdg-open`, or the program named by `openCommand`) with
`http://localhost:PORT` as its only argument, no shell. Copy URL is a button the client handles; turn on
_Plugins > Buttons that fill the message_ if your client does not run package buttons.

## Where things run

Everything runs inside the plugin process and ends with it; there are no timers while idle. The panel lists the
ports again on each press, never in the background.

## Settings

Settings > Plugins tab > Package settings > Port manager settings; every field is optional.

| Setting                                                                                                                                                                       | Default             | Meaning                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------- |
| `enabled`                                                                                                                                                                     | `true`              | Turn the tools and panel off without removing the plugin.                   |
| `tool`                                                                                                                                                                        | `auto`              | `lsof`, `ss`, `netstat`; auto picks by system.                              |
| `path`                                                                                                                                                                        | `[]`                | Absolute folders searched for the commands before the usual system folders. |
| `showUdp`                                                                                                                                                                     | `true`              | Include UDP sockets.                                                        |
| `onlyWorkspace`                                                                                                                                                               | `false`             | Start the panel on the workspace's ports only (a button flips it).          |
| `workspaceFirst`                                                                                                                                                              | `true`              | List the workspace's ports before the rest.                                 |
| `matchCommand`                                                                                                                                                                | `true`              | A command line naming a workspace path counts as started from it.           |
| `rowsShown`                                                                                                                                                                   | `15`                | Rows per panel page (3-64).                                                 |
| `cellWidth`                                                                                                                                                                   | `60`                | Characters per table cell before it is cut (10-200).                        |
| `toolRows`                                                                                                                                                                    | `100`               | Most rows `ports.list` returns (5-200).                                     |
| `started`                                                                                                                                                                     | `time`              | `time` (date and time) or `age` (`2h 5m`).                                  |
| `timeoutSeconds`                                                                                                                                                              | `10`                | How long a listing command may run (1-60).                                  |
| `urlScheme`, `urlHost`                                                                                                                                                        | `http`, `localhost` | The URL Open and Copy URL use.                                              |
| `openCommand`                                                                                                                                                                 | empty               | A program that opens a URL; empty uses `open` or `xdg-open`.                |
| `confirmPanelActions`                                                                                                                                                         | `true`              | Stop and Force kill wait for Confirm; off acts at the press.                |
| `escalateToKill`                                                                                                                                                              | `false`             | Send SIGKILL after a SIGTERM that was ignored for `killGraceSeconds`.       |
| `killGraceSeconds`                                                                                                                                                            | `3`                 | How long a SIGTERM is waited for (1-30).                                    |
| `workspaceMark`, `emptyText`                                                                                                                                                  | `●`, text           | The mark before a workspace port; what an empty list says.                  |
| `filterLabel`, `refreshLabel`, `allLabel`, `workspaceLabel`, `openLabel`, `copyLabel`, `stopLabel`, `forceLabel`, `confirmLabel`, `cancelLabel`, `previousLabel`, `nextLabel` | text                | Panel labels.                                                               |

To keep the panel beside the conversation, name `port-manager` under _Plugins > Panels docked in a sidebar_
(`pluginViews.dockedPanels`) in the client settings.
