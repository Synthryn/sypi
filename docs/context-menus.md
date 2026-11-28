# Context menus

Right-click (or Shift+F10 / the Menu key) on a message, a tool card or a path opens a menu of
actions beside the pointer. The key opens the menu of the element that has focus (a card's
button, a message with `contextMenu.focusMessages` on), else the one the pointer last rested on.

## What the menu offers

| Target     | Items                                                                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Message    | Copy text, Copy as Markdown, Quote in composer, Edit in composer (your messages), Retry from here, Fork from here, Pin message            |
| Tool card  | Copy input, Copy output (secrets masked), Open original output, Run again (read-only kinds), then the card's file and its message's items |
| Code block | Copy, Save to file (asks for a name first, inside the workspace only), Open in editor                                                     |
| File path  | Open in editor (at the written line), Copy path, Attach to the next prompt                                                                |
| Link       | Open in the system browser, Copy link                                                                                                     |

Code blocks, links and workspace files found in a message come with its menu, one group each.
A path only counts when it names a real file of the workspace. Pinned messages are listed by
`/pins` (they live as long as the client runs).

## Settings (`contextMenu.*`)

`enabled`, `rightClick`, `focusMessages`, `hiddenItems` (comma-separated item ids such as
`message.pin`), `width`, `maxLinks`, `maxPaths`, `maxCodeBlocks`, `rerunKinds`, `quotePrefix`,
and a label for every item (empty hides it). Keys: `keys.contextMenu`, `keys.contextMenuAlt`.

## Adding items

`contextMenus.registry` (exported by `features/context-menu`) holds the items. An item names its
`target` kind, a `label`, an optional `when`, and `run`; `derive(kind, fn)` makes a kind bring
further targets along (a tool card brings its message). Items are added after the menu feature
installs and removed with the function `register` returns. The ids are what `hiddenItems` names.
