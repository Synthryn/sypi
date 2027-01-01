# Keyboard

Every key in SyPi belongs to an _action_ (see [commands](actions.md)); the keymap is the table of
which chord runs which action. Chords are written `ctrl+shift+p`: any of `ctrl`, `alt`, `shift`
and `super` (the platform key), then the key. `Ctrl+Shift+P` and `shift+ctrl+p` are the same chord.

## Default keys

Generated from the action catalogue between the markers; after changing a default key, run
`node_modules/.bin/vitest run -c apps/sypi/vitest.config.ts tests/unit/sypi/actions/keyboard-reference.test.ts -u`.
Session-wide keys work anywhere except while an overlay (palette, settings...) is open and has
its own meaning for the key.

<!-- default keys: start -->

### Scope: global

- Ctrl+T: Next theme (`theme.next`)
- Ctrl+Q: Quit (`app.quit`)
- Ctrl+C: Stop the turn, clear the draft, or quit (`composer.interrupt`)
- Ctrl+V: Paste image from clipboard (`composer.pasteImage`)
- Ctrl+D: Quit when the draft is empty (`composer.eof`)
- Ctrl+K, Alt+K: Command palette (`palette.open`)
- Ctrl+B: Toggle left sidebar (`sidebar.left.toggle`)
- Ctrl+Alt+B: Toggle right sidebar (`sidebar.right.toggle`)
- F6: Focus next region (`focus.next`)
- Shift+F6: Focus previous region (`focus.previous`)
- Ctrl+N, Alt+Shift+N: New session (`session.new`)
- Alt+N: Notification center (`center.open`)
- Alt+J: Focus the newest notification (`toast.focus`)
- Ctrl+F: Find in conversation (`find.open`)
- Ctrl+O: Switch session (`session.switch`)
- Ctrl+,, Ctrl+S: Settings (`settings.open`)
- Ctrl+E, Alt+Shift+C: Expand last tool card (`tool.expandLast`)
- Alt+T: Collapse or expand the todo list (`todos.toggle`)
- Alt+Shift+T: Collapse or expand the current todo phase (`todos.togglePhase`)
- Ctrl+End: Jump to live tail (`transcript.jumpTail`)
- Ctrl+PgUp: Previous turn (`transcript.previousTurn`)
- Ctrl+PgDn: Next turn (`transcript.nextTurn`)
- Alt+A: Open a subagent (`agents.open`)
- Alt+X: Stop a subagent (`agents.stop`)
- Alt+Z: Focus mode (`focus.toggle`)
- Alt+M: Next model (`model.cycle`)
- Alt+Shift+M: Previous model (`model.cycleBack`)
- Ctrl+L: Redraw screen (`app.redraw`)
- Alt+Shift+R: Reconnect now (`app.reconnect`)
- Ctrl+Z: Suspend (`app.suspend`)
- Alt+R: Retry last request (`message.retryLast`)
- Ctrl+R: Search prompt history (`prompt.history.search`)
- Alt+Shift+E: Edit last message (`message.edit.last`)
- Alt+E: Edit draft in editor (`composer.editDraft`)
- Alt+Shift+G: Pause or resume goal (`goal.toggle`)
- Alt+Shift+D: Mark goal complete (`goal.complete`)
- Alt+Shift+P: Toggle plan mode (`plan.toggle`)
- F1: Hotkeys (`cheatsheet.open`)
- Shift+F10, Menu: Open context menu (`contextmenu.open`)
- Alt+H: Focus the home dashboard (`home.focus`)
- Alt+P: Projects (`projects.open`)
- Alt+Shift+Up: Scroll up (`transcript.lineUp`)
- Alt+Shift+Down: Scroll down (`transcript.lineDown`)
- Alt+Shift+PgUp: Scroll up half a page (`transcript.halfPageUp`)
- Alt+Shift+PgDn: Scroll down half a page (`transcript.halfPageDown`)
- PgUp: Scroll up a page (`transcript.pageUp`)
- PgDn: Scroll down a page (`transcript.pageDown`)
- Ctrl+Home: Scroll to the first message (`transcript.top`)
- Alt+G: Open lazygit (`panes.lazygit.open`)
- Alt+V: Open Neovim (`panes.nvim.open`)
- Alt+Shift+F: Pane: toggle full screen (`panes.fullscreen`)
- Alt+S: Split view (`split.toggle`)
- Alt+.: Split view: wider (`split.wider`)
- Alt+,: Split view: narrower (`split.narrower`)

### Scope: composer

- Enter: Send message (`session.send`)
- Shift+Enter: Insert newline (`composer.newline`)

### Scope: session

- Esc: Stop current task (`run.stop`)
- Alt+W, Alt+O: Approval: allow once (`approval.allowOnce`)
- Alt+Y: Approval: allow for this session (`approval.allowSession`)
- Ctrl+G, Alt+Shift+W: Approval: always allow (`approval.allowAlways`)
- Ctrl+X: Approval: deny (`approval.deny`)
- Alt+Up: Approval: scroll up (`approval.scrollUp`)
- Alt+Down: Approval: scroll down (`approval.scrollDown`)
- Alt+PgUp: Approval: page up (`approval.pageUp`)
- Alt+PgDn: Approval: page down (`approval.pageDown`)
- Shift+Esc: Stop and continue queue (`run.stopContinue`)

### Scope: pane

- Ctrl+\: Leave pane focus (`pane.escape`)

<!-- default keys: end -->

### Notes on the keys

- New line: besides Shift+Enter, `composer.newlineKey` (Alt+Enter) and Ctrl+J insert one. The
  shortcuts help (`/keys`) lists them. Ctrl+J also works over SSH and on
  phones; VS Code keeps it, so use Shift+Enter or Alt+Enter there.
- Alt+B and Alt+F move the caret a word back and forward in the message.
- Ctrl+Z suspends to the shell and `fg` resumes; in the composer only when it is empty (with a draft
  it undoes). Not on Windows.
- Alt+O also allows once; Konsole takes that chord for its own menu, so use Alt+W there.
- Alt+J moves focus to the newest notification, so its buttons and Dismiss work from the keyboard.
  Focus goes back when the notification closes.

An edit with several separate changes opens a change-by-change review (`approvals.reviewEnabled`)
that takes the keys while it is open; every key is a setting (`approvals.reviewKey*`):

| Key            | Does                                                             |
| -------------- | ---------------------------------------------------------------- |
| J, K, Down, Up | Move between changes                                             |
| Space          | Keep or drop the change under the cursor                         |
| A, R           | Keep all, drop all                                               |
| E              | Rewrite the new text of a kept change (Esc stops, Ctrl+U undoes) |
| Enter          | Apply the kept changes (Alt+W does the same)                     |
| Esc            | Back to the whole diff and the usual answers                     |

The composer also recalls sent prompts with Up and Down (`composer.historySize`). After one edit
wipes a draft (select all, then delete or cut), Up in the empty composer first brings that text
back (`composer.keepClearedDraft`, on by default).

Two keys have no chord until you give them one in the key binding editor or `keys.*`:
`keys.thinkingToggle` shows or hides the model's thinking (the `transcript.thinkingHidden`
setting) and `keys.toolActivity` cycles tool calls between detailed, short and hidden
(`chat.toolActivity`; `concise` in the file and on the Settings page is the one the key reports as Short). Every scroll chord above
can be emptied to leave its action unbound.

`keys.editDraft` runs the editor on a terminal over the window; closing the editor puts the text
back in the composer, and Ctrl+\ leaves it with the draft unchanged. The Edit last message default
moved from Alt+E to Alt+Shift+E; Alt+E now opens the draft in `$VISUAL` or `$EDITOR`.
The settings page, the session library and other overlays list their own keys in a hint line; the
ones that are settings (`settingsUi.key*`, `library.key*`) can be changed like any setting. In the
library Ctrl+X deletes the selected or marked sessions and Alt+X deletes all listed ones.

## Rebinding

Two ways, both live (no restart):

- The key binding editor on the settings page (`editors.keyKeymap`, Alt+Shift+K there): choose an
  action, press the new chord, save. The themes editor (`editors.keyThemes`) and the status line
  editor (`editors.keyStatusline`) sit beside it.
- `actions.keymap` in any settings file:

```toml
[actions.keymap."run.stop"]
keys = ["ctrl+x"] # replaces every default chord of the action

[actions.keymap."sidebar.left.toggle"]
keys = [] # an empty list unbinds it

[actions.keymap."palette.open"]
keys = ["f1"]
priority = 10 # wins a conflict
```

A key may be a sequence, its chords separated by spaces (`keys = ["f9 ctrl+t"]`, or the same in a
`keys.*` setting); the Keys tab records single chords. A sequence cannot start with a chord that is
bound by itself, since that chord acts at once: a notice names such a sequence, and it stays
unbound. `keys.chordTimeoutMs` says how long a sequence waits for its next key.

The ids are listed in [commands](actions.md). A `keys` that is not a list of names is reported
with its setting and skipped; so is a chord that cannot be read, which is left unbound.

The six _global_ chords also have their own settings (`keys.themeNext`, `keys.quit`, `keys.agents`,
`keys.lazygit`, `keys.nvim`, `keys.paneFullscreen`); a change applies at once, and a rebinding in
`actions.keymap` takes precedence.

With the vim preset, `keys.vimStartMode` (`insert` or `normal`) picks the mode SyPi starts in and
returns to after each message is sent.

Normal mode also edits the draft: `x` `X` `s` `D` `C` `S` `Y` `J` `r{char}` `p` `P` `o` `O`, and the
operators `d`, `c` and `y` with `w`, `e`, `b`, `0`, `^`, `$`, `h`, `l` (`dd`, `cc`, `yy` for lines;
`dw`, `cw`, `y$`, ...), each with a count (`3x`, `2dw`, `d2w`). `o` and `O` and the `c` commands switch to
insert mode. What they take goes into one register that `p` puts back. The text field has no
way to place the caret, so after an edit it rests at the end of the draft; motions on their own (`w`,
`b`, `0`, ...) are left to the arrow keys. `vim.yankToClipboard` (default off) also copies
what `y`, `d` and `c` took to the system clipboard; `vim.pendingHint` (default on) shows the keys of an
unfinished command, such as `d` or `2d`, beside the mode badge. Esc drops it.

### Conflicts

When two actions claim one chord, the higher `priority` wins; on a tie your own binding beats a
default, then a core action beats a package's, then the action id decides. The loser of a
conflict does not get the key. When your own binding loses, or two of yours claim one chord, a
notice says so and names the setting of each:

```text
key F9 is set for "Command palette" (palette.open) in actions.keymap."palette.open".keys and "Settings" (settings.open) in actions.keymap."settings.open".keys: only "Command palette" gets it, so change one of them
```

A binding of yours that takes a default is silent. The same rule settles slash names.

### Keys the terminal keeps

No default chord is one that Ghostty or Rex keeps for itself: Ctrl+P and Ctrl+Shift+P (Rex),
Ctrl+Tab and Ctrl+Shift+Tab (tabs), Ctrl+Shift+Up and Ctrl+Shift+Down (Rex moves tabs),
Alt+Left and Alt+Right (word jumps) and every Super/Cmd chord. The palette moved from Ctrl+P to
Ctrl+K, the session library's preview from Ctrl+P to Alt+P, and the emacs preset no longer binds
Ctrl+P (scroll up stays on Alt+Shift+Up). Ghostty takes Shift with an arrow only while text is
selected with the mouse. Shift with PageUp, PageDown, Home or End it takes the same way on macOS,
but on Linux always, to scroll its own scrollback.

### Which keys arrive where

Some terminals keep a chord or send it as another one. The hints show a bound key that arrives.
SyPi judges the terminal by its name; it cannot ask it.

| Terminal                 | Keeps or changes                                                                            | Use instead                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Kitty                    | no problem measured for Shift+Enter, Alt+Enter or Ctrl+J                                    |                                                                  |
| xterm                    | Shift+Enter is a plain Enter and sends; Alt+Enter toggles full screen                       | Ctrl+J                                                           |
| Konsole                  | Shift+Enter and Alt+Enter do nothing in the message; Ctrl+Shift+P and Alt+O are its own     | Ctrl+J, Alt+W                                                    |
| tmux                     | Shift+Enter is lost or a plain Enter, also with `extended-keys on`                          | Ctrl+J                                                           |
| VS Code (default config) | Ctrl+E, F, G, J, K, N and P; Shift+Enter arrives but SyPi cannot tell it is safe            | Alt+K, Alt+Shift+W, Alt+Shift+C, Alt+Shift+N, Alt+Enter, `/find` |
| Ghostty on Linux         | Ctrl+Enter is full screen, Ctrl+, opens its configuration, Ctrl+Shift+P its command palette | Alt+Enter, Ctrl+S                                                |

In VS Code, `"terminal.integrated.sendKeybindingsToShell": true` hands most of those keys to SyPi
(Ctrl+K also needs `"terminal.integrated.allowChords": false`).

## Key-less actions

Some actions have no default key and are reached from the palette or by command; bind them in
`actions.keymap` if you want a key: `settings.open` already has Ctrl+,, but for example
`memory.open`, `grants.open`, `extensions.open`, `mcp.open`, `skills.open`, `usage.open` and
`session.compact` have none.
