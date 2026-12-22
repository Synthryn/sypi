# Computer use

The plugin lets
the model look at your macOS desktop and, if you allow it, operate it. It uses only tools macOS already has
(`screencapture`, `osascript` with JavaScript for Automation and System Events, `pbcopy`, `pbpaste`, `sips`); nothing
is downloaded or compiled. On any other platform both tools answer that computer use is only supported on macOS.

## Install

```sh
sypi --plugin install computer
```

Or open `/plugins` in a session, choose **Computer use**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Tools

| Tool               | Actions                                                                                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `computer.read`    | `list` (displays and windows), `screenshot` (a display, a `windowId`, or a region `x,y,width,height` in points), `accessibility_tree` (front app or `app`), `clipboard_read` |
| `computer.control` | A queue of `click`, `double_click`, `right_click`, `drag`, `scroll`, `type`, `key` (`cmd+c`, `ctrl+alt+left`, `return`), `clipboard_write`, `wait`                           |

A screenshot comes back as an image result (a JPEG made smaller with `sips`) so the model sees it. The accessibility
tree is bounded by depth, element count and characters; when it is cut it says so.

## Consent: everything is off

| Setting (Plugins > Package settings)    |     Default     | Gates                                                                 |
| --------------------------------------- | :-------------: | --------------------------------------------------------------------- |
| `allowRead`                             |       off       | `list`, `screenshot`, `accessibility_tree`                            |
| `allowClipboardRead`                    |       off       | `clipboard_read` (the clipboard can hold passwords)                   |
| `allowControl`                          |       off       | all of `computer.control`: input and clipboard writes                 |
| `indicator`                             |       on        | the status line below                                                 |
| `maxActions` / `pauseMs`                |    20 / 150     | actions per call, and the pause between them so you can still stop it |
| `maxTextChars` / `clipboardChars`       |   2000 / 4000   | longest text typed or written, and longest clipboard text returned    |
| `treeDepth` / `treeNodes` / `treeChars` | 6 / 300 / 12000 | bounds on the accessibility tree                                      |
| `imageMaxPixels` / `timeoutSeconds`     |    1280 / 30    | longest screenshot side, and how long one program may run             |

These settings are sensitive: a model cannot read or change them, so it cannot grant itself anything.

On top of the settings the host enforces approval. `computer.control` declares that **every call asks** and offers no
saved grant. Both tools take part in `tools.approval` by their names, so you can pin them:

```
tools.approval = computer.control=ask,computer.read=ask      # ask every time
tools.approval = computer.control=deny                       # refuse for good
```

Approval, the settings and the stop are enforced by the host and this package's code, never by the model.

## Seeing what it does, and stopping it

While an action runs the session panel shows `Running: click at 400,300 (2/5). Cancel the run to stop.` and goes back to
`Idle.` after (setting `indicator`).

The hard stop is the cancel you already have: cancelling the run (the app's interrupt key) aborts the call. The program
doing the action is killed at once and the rest of the queue is dropped; the result says how many actions had
finished. It needs no extra key, so nothing can shadow it.

## macOS permissions

The terminal app that runs SyPi needs, in System Settings > Privacy & Security:

- **Accessibility**: to send input and read the accessibility tree.
- **Screen & System Audio Recording** (Screen Recording before macOS 15): for screenshots and window titles.
- **Automation > System Events**: macOS asks the first time input is sent.

When one is missing the tool answers (it never fails silently) with the pane to open, for example: "Accessibility
permission is missing, so SyPi cannot send input or read the accessibility tree. Open System Settings > Privacy &
Security > Accessibility: turn on the terminal app that runs SyPi, then quit and reopen that app and retry." Without
Screen Recording macOS shows only the wallpaper and hides window titles; the window list and screenshot notice this and say so.

## Privacy and threat note

- **A screenshot or the accessibility tree can show anything open on your screen**: passwords in a manager, private
  messages, tokens in a terminal. It goes to your model provider like any other tool result. Turn `allowRead` on only
  for sessions where that is acceptable, and keep sensitive windows closed.
- **Input is real.** Clicks and keys go to whatever is in front, as you. Text on the screen (a web page, a document)
  can try to instruct the model to click or type something harmful; that is why control is off, asks on every call,
  runs a bounded queue with a pause, and can be stopped.
- The clipboard is read only with `allowClipboardRead`, and written only through `computer.control`. A written clipboard
  can be pasted into the wrong place later; clear it if in doubt.
- Over SSH or in a remote session the tools act on the machine SyPi runs on, not on your screen.
- Screenshots are written to the package's data folder only while being resized, then deleted. Nothing is stored,
  uploaded or sent anywhere except in the tool result.
- Programs run without a shell and with a fixed minimal environment; text and coordinates are passed as JSON literals,
  never spliced as code.
