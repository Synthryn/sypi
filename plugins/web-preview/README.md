# Web preview

The plugin is for web app work:
it starts the project's dev server, waits until it listens, shows its address, status, recent log and
errors in a panel, takes screenshots of the running app at phone, tablet and desktop sizes, and ends the
server when you stop it. Nothing is downloaded and nothing leaves the machine.

## Install

```sh
sypi --plugin install web-preview
```

Or open `/plugins` in a session, choose **Web preview**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface              | What it does                                                                                                                                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/preview`           | Starts the dev server (unless it runs) and opens the panel: status chip and address, **Stop server** / **Restart** / **Start server**, **Refresh**, **Copy URL**, errors and the recent server log, a box to screenshot another page, a button per viewport and **All sizes**. |
| `/preview stop`      | Stops the server. `/preview restart` stops and starts it.                                                                                                                                                                                                                      |
| `/preview shot`      | `/preview shot [viewport name or width] [/page]`: one picture (default viewport and page when omitted). `/preview shots [/page]` takes every viewport.                                                                                                                         |
| `preview.screenshot` | The model's tool: `{path, width}`. The picture goes to your panel (with **Attach to message**, **Copy path** and **Discard**); the model gets where it is saved, not the pixels.                                                                                               |

The server is a **host job**: it shows in the Jobs tray with its output and the tray's stop ends it. The
server also ends when the plugin stops (a closed session, a disabled or removed package).

## Which command starts the server

The `command` setting if set; otherwise the first of the `scripts` setting (default `dev`, `start`,
`serve`) that package.json defines, run with the package manager the lock file names (`pnpm`, `yarn`, `bun`;
`npm` otherwise): `pnpm run dev`. The command is split into words with quotes honoured and run without a
shell, in the workspace, with a fixed environment (`PATH` has `node_modules/.bin`, then `pathFolders`, then
the usual install folders; `BROWSER=none` so the server does not open a window).

The port is the `port` setting, else a `--port`/`-p`/`PORT=` the command names, else the address the server
prints (`http://localhost:5173/`; the printed port wins over a guess when the first port was taken). The
plugin waits up to `startSeconds` for the port to accept connections; a server that ends first, or never
listens, is reported with its last error line.

## Screenshots

Pictures are taken with a locally installed Chromium-family browser (Google Chrome, Chromium, Microsoft
Edge or Brave; the `engine` setting names an executable), headless, with a throwaway profile, at the
viewport size, and saved as PNG in the plugin's data folder under `shots/`. The oldest beyond `keepShots`
are removed. `capture` decides how:

| `capture`        | Behaviour                                                                                                                                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auto` (default) | A local browser when one is found; else, if the browser package's tools are installed, the tool result and the panel tell the agent to call them (`browser.open`, then `browser.screenshot`, names in `browserOpenTool`/`browserShotTool`); else the panel explains what to install. |
| `local`          | Only a local browser.                                                                                                                                                                                                                                                                |
| `browser`        | Always hand over to the browser package's tools (the panel offers **Ask the agent to screenshot**, which writes the message for you).                                                                                                                                                |
| `off`            | No screenshots.                                                                                                                                                                                                                                                                      |

The browser package must be allowed to reach `localhost` in its own settings; this plugin does not change
that.

**Attach to message** puts the picture on the message you are writing (client setting _Plugins > Buttons
that fill the message_). A picture over `attachMaxKilobytes` is not offered for attaching; use a smaller
viewport. The model cannot see the picture unless you attach it (or uses the browser package's tools).

## Consent

`preview.screenshot` goes through the host's ordinary plugin approval (Deny, Allow once, Always allow for
this workspace, Always allow). Two settings decide more: `modelTool` (default on) lets the model call it at
all, and `toolStartsServer` (default **off**) lets that call start the dev server, which runs your project's
script. With it off the model is told to ask you to run `/preview`.

## Settings

Package settings (Settings > Plugins tab > Package settings > Web preview settings); every one is optional.

| Setting                                    | Default                              | What it does                                                                           |
| ------------------------------------------ | ------------------------------------ | -------------------------------------------------------------------------------------- |
| `enabled`, `modelTool`, `toolStartsServer` | true, true, false                    | Whole plugin, the model's tool, and whether the tool may start the server.             |
| `command`, `scripts`                       | "", `["dev","start","serve"]`        | The server command, or the package.json scripts to look for.                           |
| `port`, `startSeconds`                     | 0 (detect), 60                       | The port, and how long to wait for it.                                                 |
| `logLines`, `errorLines`                   | 12, 5                                | Log and error lines in the panel (0 errors hides that section).                        |
| `viewports`, `defaultViewport`             | mobile, tablet, desktop              | 1-8 `{name, width, height}`; the one the tool and **shot** use when none is named.     |
| `defaultHeight`, `path`, `settleSeconds`   | 800, `/`, 2                          | Height of an unlisted width, the page when none is named, seconds the page runs first. |
| `capture`, `engine`                        | auto, ""                             | See above; the browser executable.                                                     |
| `browserOpenTool`, `browserShotTool`       | `browser.open`, `browser.screenshot` | The browser package's tool names.                                                      |
| `keepShots`, `attachMaxKilobytes`          | 12, 600                              | Pictures kept; the largest one Attach offers.                                          |
| `preview`, `hostJobs`, `pathFolders`       | true, true, []                       | Draw pictures in the panel; Jobs tray entry; folders searched for programs first.      |

## Limits

- The panel refreshes when you act in it (or run `/preview`); a server that dies later shows as stopped on
  the next **Refresh**. The Jobs tray always shows the real state.
- One server per workspace, shared by all sessions. If the plugin process is killed without warning (not
  stopped), the server it started keeps running; stop it from the Jobs tray before that, or kill its port.
- Pictures are PNG at the viewport size (no full-page capture); a page that needs more than
  `settleSeconds` to draw can come out half-loaded.
