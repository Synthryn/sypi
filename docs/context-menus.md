# Context menus

Right-click (or Shift+F10 / the Menu key) on a message, a tool card or a path opens a menu of
actions beside the pointer. The key opens the menu of the element that has focus (a card's
button, a message with `contextMenu.focusMessages` on), else the one the pointer last rested on.

## What the menu offers

| Target      | Items                                                                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Message     | Copy text, Copy as Markdown, Quote in composer, Edit in composer (your messages), Retry from here, Fork from here, Annotate, Pin message  |
| Diff change | Annotate (on the review page, with a button and the `m` key)                                                                              |
| Tool card   | Copy input, Copy output (secrets masked), Open original output, Run again (read-only kinds), then the card's file and its message's items |
| Code block  | Copy, Save to file (asks for a name first, inside the workspace only), Open in editor                                                     |
| File path   | Open in editor (at the written line), Copy path, Attach to the next prompt                                                                |
| Link        | Open in the system browser, Copy link                                                                                                     |

Code blocks, links and workspace files found in a message come with its menu, one group each.
A path only counts when it names a real file of the workspace. Pinned messages are listed by
`/pins`, which jumps to a pin or unpins it. Pins are kept per session in `pins.json` in the SyPi
home, with the start of each message, so they are still listed after a restart
(`contextMenu.persistPins` off keeps them for the running client only and writes nothing).

## Settings (`contextMenu.*`)

`enabled`, `rightClick`, `focusMessages`, `hiddenItems` (comma-separated item ids such as
`message.pin`), `width`, `maxLinks`, `maxPaths`, `maxCodeBlocks`, `rerunKinds`, `quotePrefix`,
`pluginItems`, `persistPins`, and a label for every item (empty hides it). Keys:
`keys.contextMenu`, `keys.contextMenuAlt`.

## Annotate

Annotate pins a note to lines of a message (menu item `message.annotate`, also on the message action
bar when listed in `messageActions.items`) or of a change on the review page (menu item, button, or
the `m` key; `changesReview.allowAnnotate`, `changesReview.keyAnnotate`). An editor opens on the
numbered lines with a line field (`2`, `2-4`, empty for all) and a note field; Enter adds the note.
There is no slash command. Notes wait in a tray over the prompt, each with a remove button. The next
prompt sent goes with a block listing each note as source, quoted excerpt (at most
`annotate.excerptLines` lines) and note; the notes in that block leave the tray once the runtime took the prompt (notes added meanwhile stay).
`annotate.enabled` off hides every entry and discards the notes already pinned.

## Adding items

`contextMenus.registry` (exported by `features/context-menu`) holds the items. An item names its
`target` kind, a `label`, an optional `when`, and `run`; `derive(kind, fn)` makes a kind bring
further targets along (a tool card brings its message). An item may name a `heading`, a caption
drawn above the first item of its group. Items are added after the menu feature installs and
removed with the function `register` returns. The ids are what `hiddenItems` names.

## Items from packages

A package declares menu items in its manifest (`menus`, see the [plugin SDK](plugin-sdk.md)): a
target kind (`message`, `code`, `path` or `link`), a label, and the name of one of its own
commands. The menu draws them last on that target, under the package's name
(`contextMenu.pluginHeading`, `{plugin}`), and choosing one runs the command as if the person had
typed it with the target's text as the argument: a message's markdown, a code block, a file path
or a link. The normal consent for plugin commands applies, and a refusal is reported in the
transcript. An item shows only while its package is enabled and its command is on offer as a slash
command (`pluginViews.commands` and `pluginViews.hiddenCommands` apply). Its id for `hiddenItems`
is `plugin.<package id>.<item id>`; `contextMenu.pluginItems` turns all of them off. An item with a
`prefill` does not run the command: it puts `/<command> <prefill> <text>` in an empty message for the
person to finish (`contextMenu.prefillBusy` is the notice when the message already has text).

## The message action bar

The button under the pointer or focus is named beside the row, and the message time stays on its edge.

Under each message a small bar offers the menu's own message items (copy, copy as Markdown,
retry from here, fork from here, quote, pin), so a button does exactly what its menu item does.
The transcript draws it in slot `message.actions`. `messageActions.show` picks `hover` (pointer
over the message, or focus in it), `focus` (the message takes Tab focus; only then) or `always`;
`messageActions.items` lists the item ids and their order (a package's message item can be added by
id); `align`, `reserveRow`, `enabled` and the button words are settings too. The bar is left off a
reply that is still streaming and off the earlier pieces of a long turn.

Fork copies the history up to the message into a new session, listed in the library under the
original, which is left as it was; `/tree` lists the session family to jump between forks.
