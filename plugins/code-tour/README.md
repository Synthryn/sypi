# Code tour

The plugin plays guided
walkthroughs of a codebase: a tour is a list of steps, each a file, a line range, a title and a markdown
note, and the panel shows one step at a time with the code beside the explanation. The agent can write
tours for you. It makes no model calls and adds no prompt text beyond the tool description.

## Install

```sh
sypi --plugin install code-tour
```

Or open `/plugins` in a session, choose **Code tour**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## `/tour-code` (aliases `/walkthrough`, `/ct`)

| You type                                   | What happens                                                          |
| ------------------------------------------ | --------------------------------------------------------------------- |
| `/tour-code`                               | Lists the tours of the tours folder                                   |
| `/tour-code <name>`                        | Plays a tour: its file stem, or a unique part of the stem or title    |
| `/tour-code next`, `back`, `step <n>`      | Moves in the open tour                                                |
| `/tour-code new <topic>`                   | Offers a button that puts a request for the agent in the message box  |
| `/tour-code record <file>:<lines> [title]` | Adds a step to the open tour, or to `recorded.json` when none is open |
| `/tour-code record`                        | The same as a form: file and lines, title, note                       |

A tour named `list`, `new`, `record`, `next`, `back` or `step` is opened from the list instead. A file's
context menu has **Add to code tour**, which puts `/tour-code record <path>` in the message.

## Tour files

`.sypi/tours/<name>.json` (setting `toursFolder`), at most 40 steps and 24 KiB:

```json
{
  "title": "How a request is authorised",
  "description": "From the router to the token check.",
  "steps": [
    {
      "file": "src/router.ts",
      "line": 12,
      "endLine": 30,
      "title": "Entry",
      "note": "Every request starts **here**."
    }
  ]
}
```

`endLine` and `note` are optional; unknown keys, a path outside the workspace and a range that ends before it
starts are errors. A file that is not a valid tour shows in the list with its error.

## The panel

Per step: a badge row (**Step 2 of 5**, **Stale step**), a progress bar and dots (`●` passed, `◉` here,
`○` to come, `⚠` stale), the buttons, the title, `file:lines`, the note (its markdown marks removed:
the panel draws plain text), and an excerpt of the code with the highlighted lines marked `▌` and a
few lines of context. **Next** (**Done** on the last step) and **Back**, first so they stay on screen
in a short panel, move; **Open in editor** opens the file at the step's first line; a **Steps** list jumps anywhere;
**Record a step** adds one. Every control is a button or a choice, so Tab and Enter work as well as a tap.

Steps are checked against the code when a tour opens and on **Refresh**, and the step on screen every time
it is drawn. A step whose file is gone or is shorter than its range is a **stale step**: the panel shows why
instead of code, and the model is told when it writes one.

## Tool

| Tool              | What it does                                                                                                                                   | Asks |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `code_tour_write` | Saves a tour (`title`, `steps`, optional `description`, `id`, `replace`) after checking every step; asks on every call, since it writes a file | yes  |

The model reads the code, then calls the tool. A tour with a stale step is not saved: the answer lists the
steps and why, so the model fixes them. The write goes through the host's approval dock (a new file, or with
`replace` one that is unchanged since it was read). An existing tour is never overwritten without `replace`.

## Settings

| Setting                               | Default                    | Effect                                          |
| ------------------------------------- | -------------------------- | ----------------------------------------------- |
| `toursFolder`                         | `.sypi/tours`              | Where tours are read and written (in workspace) |
| `excerptLines`                        | 16 (3 to 80)               | Most code lines one step shows                  |
| `contextLines`                        | 3 (0 to 20)                | Lines around the highlighted range              |
| `showDots`, `showProgress`            | true                       | The dots row and the progress bar               |
| `nextLabel`, `backLabel`, `openLabel` | Next, Back, Open in editor | Button words                                    |

## Tests

Tests run from the repository root with `pnpm test --files plugins/code-tour/test/<file>.test.ts`; see CONTRIBUTING.md.
