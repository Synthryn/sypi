# Scratchpad (optional)

`@sypi/scratchpad` is separately installed; core neither imports nor bundles it. It keeps your working
notes for the current workspace: named Markdown pads you edit in a panel, pin, attach to a message
and quickly add to from anywhere. The model can read and write them, so the two of you can share a
running list of decisions, open questions and tasks. It makes no model calls and adds no prompt text
beyond the tool descriptions.

## Storage

Each pad is a plain markdown file, `<name>.md`, in the package's data folder under a folder named by
a digest of the workspace's path, so every workspace has its own pads, they survive restarts and you
can edit, copy and back them up with ordinary tools. The pinned pad's name is in `.pinned` beside
them. Names use letters, digits, space, dot, dash and underscore (48 characters). At most `maxPads`
pads of `maxPadBytes` bytes each are kept; a write that does not fit is refused, never cut.

## `/pad`

| You type      | What happens                                                                                               |
| ------------- | ---------------------------------------------------------------------------------------------------------- |
| `/pad`        | The panel: the pinned pad above the list, the list, the chosen pad formatted, and its controls             |
| `/pad <name>` | The panel with that pad chosen (a unique part of the name works); a name no pad has opens the new-pad form |

In the panel:

- **View.** The pad is shown formatted (`renderMarkdown`): headings and paragraphs apart, `- [ ]` / `- [x]`
  tasks with glyphs you choose, lists as bullets, quotes marked, fenced code as code. Turn it off to see the text as written.
- **Add a line** under the pad appends a line (`\n` is a new line). **Edit** opens a form with the name and
  the whole text (`\n` is a new line; a pad too long for one field is edited by adding lines). **Delete** asks first.
- **Pin** keeps a pad above the list whichever pad is chosen, and makes it the one a new session
  opens on. **Unpin** releases it.
- **Attach to message** puts the pad's text, worded by `attachTemplate`, in the message you are writing.
  Pads are never put in the conversation unless you press it. **Copy** copies the same text.
- To dock the panel beside the conversation set the client setting _Plugins > Panels docked in a
  sidebar_ to `scratchpad`.

## Adding text

- **Add to pad** in the context menu of a message or a code block, and the panel's **Add selection** and
  **Add clipboard** buttons (the client asks before it reads them), run `/pad-add`: the text goes
  to the pinned pad (`captureToPinned`), otherwise to the pad named by `capturePad` (`inbox`), shaped
  by `captureTemplate` (`{text}`).

## Tools

| Tool        | What it does                                                                                          | Asks |
| ----------- | ----------------------------------------------------------------------------------------------------- | ---- |
| `pad.read`  | One pad's text by name (a unique part works), or the list of pads with no name                        | no   |
| `pad.write` | `append` (default) adds text on a new line at the end, `replace` overwrites; a new name creates a pad | yes  |

`pad.write` goes through the host's ordinary tool consent: Deny, Allow once, or Always allow for this
workspace or everywhere, which is where you choose whether it asks every time. Two settings go further:
`agentRead` and `agentWrite` switch each tool off for the package, whatever the host has granted.

## Settings

Package settings (`pluginConfiguration`): `agentRead`, `agentWrite`, `maxPads` (1-100), `maxPadBytes`
(500-8000), `sort` (`recent` or `name`), `capturePad`, `captureToPinned`, `captureTemplate`,
`renderMarkdown`, the glyphs `bulletGlyph`, `doneGlyph`, `todoGlyph`, `quoteGlyph`, `pinGlyph`,
`pinnedLines` (1-40), `attachTemplate` (`{name}`, `{text}`), and the button words `attachLabel`,
`copyLabel`, `editLabel`, `pinLabel`, `unpinLabel`, `newLabel`, `deleteLabel`, `selectionLabel`,
`clipboardLabel`. An unknown key or a value out of range refuses the configuration.

## Requested access

`presentation.publish` for the panel; the data folder (`dataDirectory`) for the pads. No network, no
workspace file access and no model calls.
