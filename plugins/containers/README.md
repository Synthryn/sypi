# Containers

The plugin works through the
container command line client already on your machine (`docker`, `podman` or `nerdctl`, found on `PATH`;
nothing is downloaded) so the agent and you can see what runs, read logs, and start, stop or rebuild things,
with every change asked about first.

## Install

```sh
sypi --plugin install containers
```

Or open `/plugins` in a session, choose **Containers**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                               | What it does                                                                                                                                                                                                                                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/containers [view]`                  | A panel: runtime and count badges (running, stopped, unhealthy), a table of containers with state glyphs, buttons to pick one (Logs, Restart/Start, Stop/Remove, Copy id, Mention in message), and tabs for compose services, images, volumes and networks. Compose services get Up, Restart and Down. |
| `containers.list` (read-only)         | Containers, images, volumes, networks or the workspace's compose services as a table. `all` includes stopped containers, `filter` keeps rows containing the text.                                                                                                                                      |
| `containers.inspect` (read-only)      | The facts people look for first as a table (state, health, ports, mounts, networks, restart policy) and the whole document as text. Environment values are hidden unless `showEnv`.                                                                                                                    |
| `containers.logs` (read-only)         | The end of a log (`tail`, `since`, `timestamps`). With `follow` the log runs as a job in the host's Jobs tray; the call returns the first lines and the job id.                                                                                                                                        |
| `containers.stats` (read-only)        | A one-time snapshot of CPU, memory, network, block IO and processes.                                                                                                                                                                                                                                   |
| `containers.compose.logs` (read-only) | The end of the logs of the workspace's compose services.                                                                                                                                                                                                                                               |
| `containers.act`                      | `start`, `stop`, `restart` or `rm` for named containers. Asks every call.                                                                                                                                                                                                                              |
| `containers.exec`                     | Runs a program in a running container (no shell: program and arguments are separate strings). Asks every call.                                                                                                                                                                                         |
| `containers.compose`                  | `up` (detached), `down`, `restart` or `build` for the compose file. Asks every call.                                                                                                                                                                                                                   |
| `containers.build`                    | Builds an image from a workspace folder. Asks every call.                                                                                                                                                                                                                                              |
| Status segment                        | With `statusSegment`: the running count in the status line, in the host's warning or danger colour while a container is unhealthy. Updated on model requests, tool calls and panel use, no more often than `statusPollSeconds`.                                                                        |

Tool results are cards: lists as tables, logs and command output as text. A call refused before anything ran
(unknown name, no client found, compose file outside the workspace) comes back as a result with
`refused: true` and the reason.

## Consent

The read-only tools run under the host's ordinary plugin approval. `containers.act`, `.exec`,
`.compose` and `.build` are marked `everyCall`: each call asks on its own, offers no saved grant, and the
approval shows the call's arguments; the result repeats the exact command that ran (`docker stop -t 5 web`).
Nothing goes through a shell. Names never start with `-`, paths are checked to stay inside the workspace
(links followed), and the client runs with a fixed environment (the runtime's variables are not handed on,
only the ones that say which engine to reach: `DOCKER_HOST` and similar).

In the panel the change buttons first show the exact command and wait for **Confirm** (`confirmPanelActions`,
on by default; off runs a press at once, as your own action).

## Where things run

Everything runs inside the plugin process, in the workspace, and ends with it. Followed logs are registered with
the host (`job.register`): they show in the Jobs tray and `/jobs` with their output as it arrives, the tray's stop
reaches the client, and they end by themselves after `followSeconds`. A host that refuses the registration
means the log is not followed (nothing would show it).

To keep the panel beside the conversation, name `containers` under _Plugins > Panels docked in a sidebar_
(`pluginViews.dockedPanels`) in the client settings.

## Settings

Settings > Plugins tab > Package settings > Containers settings; every field is optional.

| Setting                                            | Default                                     | Meaning                                                                                       |
| -------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `enabled`                                          | `true`                                      | Turn the tools, panel and status off without removing the plugin.                             |
| `runtime`                                          | `auto`                                      | `docker`, `podman`, `nerdctl`; auto takes the first found in that order.                      |
| `context`                                          | empty                                       | The engine to reach: docker context, podman connection or nerdctl namespace.                  |
| `path`                                             | `[]`                                        | Absolute folders searched for the client before `PATH` and the usual install folders.         |
| `composeFile`                                      | empty                                       | The compose file relative to the workspace; empty finds `compose.yaml`, `docker-compose.yml`. |
| `listLimit`                                        | `50`                                        | Rows in a list result (1-200).                                                                |
| `logTail`                                          | `100`                                       | Log lines when a call does not say (1-5000).                                                  |
| `outputBytes`                                      | `24000`                                     | Bytes of command output kept; the end is kept.                                                |
| `timeoutSeconds`                                   | `30`                                        | How long a read-only call may take.                                                           |
| `actionTimeoutSeconds`                             | `300`                                       | How long a change (stop, up, build...) may take.                                              |
| `showEnv`                                          | `false`                                     | Whether inspect shows environment variable values.                                            |
| `showStopped`                                      | `true`                                      | Whether lists include stopped containers when a call does not say.                            |
| `hostJobs`                                         | `true`                                      | Whether followed logs run in the Jobs tray (off refuses `follow`).                            |
| `followSeconds`                                    | `600`                                       | How long a followed log runs before it ends.                                                  |
| `followPreviewSeconds`                             | `2`                                         | How long a follow call waits for the first lines.                                             |
| `maxFollowing`                                     | `4`                                         | Followed logs at once.                                                                        |
| `panelRows`                                        | `20`                                        | Rows a panel table draws.                                                                     |
| `panelLogLines`                                    | `12`                                        | Log lines the panel shows for the chosen container.                                           |
| `confirmPanelActions`                              | `true`                                      | Whether panel change buttons show the command and wait for Confirm.                           |
| `statusSegment`                                    | `false`                                     | Whether the status line shows the running count.                                              |
| `statusPollSeconds`                                | `15`                                        | Seconds between status checks.                                                                |
| `statusFormat`                                     | `{running} running`                         | Status text; `{running}`, `{total}`, `{unhealthy}` are replaced.                              |
| `unhealthyFormat`                                  | `{running} running · {unhealthy} unhealthy` | Status text while a container is unhealthy.                                                   |
| `unhealthyTone`                                    | `danger`                                    | The status colour then: `info`, `warning` or `danger`.                                        |
| `runningGlyph` / `stoppedGlyph` / `unhealthyGlyph` | `●` `○` `⚠`                                 | The marks in the panel table (up to 4 characters).                                            |

## Limits worth knowing

- The compose commands use the client's own `compose` subcommand; a client without one fails with its own message.
- Podman's and nerdctl's JSON differs a little from docker's; the lists read both, but a field a client does not print stays empty.
- Unhealthy means a failing health check, a restarting container or a dead one.
