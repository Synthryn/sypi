# Screenshot

The plugin captures the screen, a
window or a region with the capture program your machine already has (nothing is downloaded), saves the
picture in the package's own data folder and puts it on the message you are writing, so the model sees it.

## Install

```sh
sypi --plugin install screenshot
```

Or open `/plugins` in a session, choose **Screenshot**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                                          | What it does                                                                                                                                                                                                         |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/shot [region\|window\|screen] [delay seconds]` | Takes the picture (the setting `mode` and `delaySeconds` when you say nothing) and shows it in a panel with **Attach to message**, **Copy path** and **Discard**, plus buttons for another Region, Window or Screen. |
| `/shot-region`, `/shot-window`, `/shot-screen`   | The same with the kind fixed, so each has its own palette entry.                                                                                                                                                     |
| `screenshot.capture`                             | The model's tool: `mode` and `delaySeconds`. It shows your screen, so **every call asks** and offers no saved grant; approved, it returns the picture. Cancelling the picker is a result.                            |

**Attach** asks the client to put the picture on the unsent message (the client button intent
`client:attach:<path>`, which works while the client setting _Plugins > Buttons that fill the message_ is on,
as it is by default). It never sends anything: you press Send.

When the model calls `screenshot.capture` and you approve that call, the result carries the picture, so the
model sees it (`sendToModel = "ask"`, the default). A plugin's reply is limited to 64 KiB, so a capture over
`modelImageBytes` goes as a smaller JPEG made with the resizer below; with no resizer the model gets only the
path. `sendToModel = "never"` always returns only where the picture is saved; it then reaches the model when
you attach it. A profile that withholds images from the model still withholds this one.

A real screen is several megabytes and a message carries about 1 MiB of pictures, so a capture over
`attachBytes` gets a smaller JPEG copy next to it, made with the machine's own resizer (`sips` on macOS,
ImageMagick's `magick` or `convert` elsewhere). Attach and the preview use that copy; Copy path gives the
original. With no resizer the panel says the capture is too large and offers no Attach.

## Capture programs

| Platform | Program (first found is used)                                           | Region |  Window   | Screen |
| -------- | ----------------------------------------------------------------------- | :----: | :-------: | :----: |
| macOS    | `screencapture` (built in)                                              |  yes   |    yes    |  yes   |
| Wayland  | `grim` (+ `slurp` for a region), then `gnome-screenshot`, then `import` |  yes   | no (grim) |  yes   |
| X11      | `gnome-screenshot`, then `import` (ImageMagick), then `grim`            |  yes   |    yes    |  yes   |

Programs are looked for in `path`, then `PATH` and the usual folders (`systemPath` off searches `path` only);
`backend` pins one. If none can take the kind of capture you asked for, the answer says what to install and
which kind each program can do. The programs run without a shell and with a fixed environment; on Linux the
display session (`DISPLAY`, `WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR`, `XAUTHORITY`) is taken from the usual places, from
the `environment` setting (`["DISPLAY=:1"]`), or from the runtime's own variables when `envPassthroughNames`
names them (`["XAUTHORITY"]`; none are passed by default).

## Where capture happens

The picture is taken **on the machine SyPi runs on**. Over SSH that is the remote host, not the computer in
front of you, and it needs a desktop session there (on macOS also Screen Recording permission for the
terminal app that started SyPi). Every refusal repeats this in the words of the setting `hostNote`.

## Settings

Package settings (Settings > Plugins tab > Package settings > Screenshot settings), all optional:

| Setting                                                                                                                                                               | Default         | Meaning                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                                                                                                                                                             | `true`          | Whether `/shot`, the panel and the tool work.                                                                                                               |
| `modelTool`                                                                                                                                                           | `true`          | Whether the model may call `screenshot.capture` at all.                                                                                                     |
| `mode`                                                                                                                                                                | `region`        | What `/shot` and the tool capture when not told.                                                                                                            |
| `delaySeconds`                                                                                                                                                        | `0`             | Wait before capturing (0-30), to put a menu in place.                                                                                                       |
| `format`                                                                                                                                                              | `png`           | `png` or `jpg`.                                                                                                                                             |
| `cursor`                                                                                                                                                              | `false`         | Include the pointer where the program can.                                                                                                                  |
| `backend`                                                                                                                                                             | `auto`          | `auto`, `screencapture`, `grim`, `gnome-screenshot` or `import`.                                                                                            |
| `path`, `systemPath`, `environment`                                                                                                                                   |                 | Where the programs are, and the display session they use.                                                                                                   |
| `timeoutSeconds`                                                                                                                                                      | `120`           | How long a capture may wait (the person choosing a region counts).                                                                                          |
| `keepLast`                                                                                                                                                            | `20`            | Pictures kept in the data folder; older ones go after a capture.                                                                                            |
| `attachBytes`                                                                                                                                                         | `600000`        | Largest file Attach may use; keep it equal to the client setting _Largest image_ (at most 700000).                                                          |
| `attachMaxPixels`                                                                                                                                                     | `1600`          | Longest side of the smaller copy made when a capture is over `attachBytes`.                                                                                 |
| `sendToModel`                                                                                                                                                         | `ask`           | `ask`: an approved model call returns the picture; `never`: it returns only the path.                                                                       |
| `modelImageBytes`, `modelMaxPixels`                                                                                                                                   | `40000`, `1280` | Largest picture returned to the model (8000-44000 bytes) and the longest side of the smaller copy made for it.                                              |
| `saveFolder`                                                                                                                                                          | empty           | An absolute folder every capture is also copied into (created if missing); empty keeps them in the data folder only.                                        |
| `attachQuality`                                                                                                                                                       | `75`            | JPEG quality (10-100) of that copy.                                                                                                                         |
| `preview`                                                                                                                                                             | `true`          | Draw the picture in the panel.                                                                                                                              |
| `title`, `idleText`, `hostNote`, `savedFormat`, `shrunkFormat`, `tooBigText`, `attachLabel`, `copyLabel`, `discardLabel`, `regionLabel`, `windowLabel`, `screenLabel` |                 | The panel's words; `savedFormat` replaces `{name}`, `{mode}` and `{size}`, `shrunkFormat` `{size}` and `{kb}`, `tooBigText` `{kb}`, `{limit}` and `{path}`. |

## Privacy

A picture can show anything on the screen. The model's tool asks every call; the panel's buttons and `/shot`
are your own action. Pictures stay in the package's data folder (`<state>/data/screenshot`) and the `saveFolder` you
choose, go to the model only as the result of a call you approved (and only with `sendToModel = "ask"`), and only
the newest `keepLast` are kept in the data folder; copies in `saveFolder` are yours and never deleted. **Discard** deletes a picture at once and
only ever deletes files this package made.
