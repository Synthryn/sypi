# Rebind a key

Change a keyboard shortcut to one your terminal sends and your hands can reach, by writing one
file.

Put the change in `~/.sypi/keybindings.json`:

```json
{
  "app.model.select": "ctrl+shift+m",
  "app.tools.expand": ["ctrl+o", "alt+o"]
}
```

Then run `/reload` in the session. SyPi rereads the file and the new key works at once.

## Where the keybindings file lives

`~/.sypi/keybindings.json`, one file, global to every project.

There is no project version of this file, and the Settings screen does not edit keybindings.

SyPi never creates the file. Create it yourself, with a JSON object at the top level.

## What one line looks like

Each key of the object is an action id. Each value is one key, or an array of keys.

```json
{
  "tui.editor.cursorUp": ["up", "ctrl+p"],
  "app.session.tree": "ctrl+shift+t",
  "app.thinking.cycle": []
}
```

An array binds the action to every key in it. An empty array removes the action's keys, so nothing
triggers it.

A value that is not a string and not an array of strings is dropped. The action keeps its default.

## How to write a key

Write `modifier+key`, lowercase, joined with `+`. The modifiers are `ctrl`, `shift`, `alt`, and
`super`, and you can combine them: `ctrl+shift+x`, `alt+ctrl+]`.

The key itself is one of:

| Group         | Values                                                                                                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Letters       | `a` to `z`                                                                                                                                                       |
| Digits        | `0` to `9`                                                                                                                                                       |
| Function keys | `f1` to `f12`                                                                                                                                                    |
| Named keys    | `escape`, `esc`, `enter`, `return`, `tab`, `space`, `backspace`, `delete`, `insert`, `clear`, `home`, `end`, `pageUp`, `pageDown`, `up`, `down`, `left`, `right` |
| Symbols       | `` ` `` `-` `=` `[` `]` `\` `;` `'` `,` `.` `/` `!` `@` `#` `$` `%` `^` `&` `*` `(` `)` `_` `+` <code>&#124;</code> `~` `{` `}` `:` `<` `>` `?`                  |

Write `alt` even on macOS. SyPi prints it as `option` in the legends and reads it as `alt` from the
file.

## Which actions you can bind

Seventy, in two families:

- `tui.*` actions belong to the editor and to any list: cursor movement, deletion, submit,
  selection, and the text selection toggle.
- `app.*` actions belong to the session: interrupt, exit, suspend, model switching, the message
  queue, the session pickers, and the session tree.

[Keybinding actions](../reference/keybinding-actions.md) lists every id with its default key.

An id SyPi does not know is ignored. Check the spelling against that page if a binding does
nothing.

## Apply a change without restarting

Run `/reload`. It rereads `keybindings.json` along with the profile, the settings, the themes, and
the extensions.

Restarting SyPi works too.

## Two starting points

Emacs motion in the composer:

```json
{
  "tui.editor.cursorUp": ["up", "ctrl+p"],
  "tui.editor.cursorDown": ["down", "ctrl+n"],
  "tui.editor.cursorLeft": ["left", "ctrl+b"],
  "tui.editor.cursorRight": ["right", "ctrl+f"],
  "tui.editor.deleteCharBackward": ["backspace", "ctrl+h"]
}
```

Keys for the session pickers, which ship unbound:

```json
{
  "app.session.new": "ctrl+shift+n",
  "app.session.tree": "ctrl+shift+t",
  "app.session.fork": "ctrl+shift+f",
  "app.session.resume": "ctrl+shift+r"
}
```

Adding a key to one action does not take it from another. Bind `tui.editor.cursorUp` to `ctrl+p`
and `app.model.cycleForward` still holds `ctrl+p` as well, and still wins — session actions run
before composer actions. Clear the other action in the same file:

```json
{
  "tui.editor.cursorUp": ["up", "ctrl+p"],
  "app.model.cycleForward": []
}
```

## If the file uses old action ids

SyPi renames them for you on the next start, and rewrites the file with the current ids in the
order SyPi uses.

`cursorUp` becomes `tui.editor.cursorUp`. `expandTools` becomes `app.tools.expand`. `interrupt`
becomes `app.interrupt`.

If the file already holds both the old id and the new one, SyPi keeps the new one and drops the
old.

## If the file is malformed

SyPi ignores it and uses every default. It prints no error, so a stray comma looks like a rebind
that did not take.

Check the file parses:

```bash
node -e 'JSON.parse(require("fs").readFileSync(process.env.HOME + "/.sypi/keybindings.json", "utf8")); console.log("ok")'
```

```
ok
```

A parse error names the line and column to fix.

## If two actions share one key

SyPi records the collision and does not report it. Nothing warns you, on screen or in a log.

Read your own file when a key stops behaving. One key in two values is the usual cause.

## Next

- [Keybinding actions](../reference/keybinding-actions.md) — every action id and its default key
- [Keyboard shortcuts](../session/keyboard-shortcuts.md) — what each key does before you change it
- [Change a setting](change-a-setting.md) — the other file that changes how the session behaves
