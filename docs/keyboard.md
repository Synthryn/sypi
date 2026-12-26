# Keyboard

Every key in SyPi belongs to an _action_ (see [commands](actions.md)); the keymap is the table of
which chord runs which action. Chords are written `ctrl+shift+p`: any of `ctrl`, `alt`, `shift`
and `super` (the platform key), then the key. `Ctrl+Shift+P` and `shift+ctrl+p` are the same chord.

## Default keys

Session-wide keys work anywhere except while an overlay (palette, settings...) is open and has
its own meaning for the key.

| Key                                  | Action                                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| Enter                                | Send the message (composer)                                                               |
| Shift+Enter, Alt+Enter, Ctrl+J       | New line in the message (`composer.newlineKey`); Ctrl+J also over SSH and on phones       |
| Alt+B, Alt+F                         | Move the caret a word back, forward in the message                                        |
| Esc                                  | Stop the current task                                                                     |
| Shift+Esc                            | Stop and continue with the queue                                                          |
| Ctrl+K                               | Command palette                                                                           |
| Ctrl+,                               | Settings                                                                                  |
| Ctrl+N                               | New session                                                                               |
| Ctrl+O                               | Session library (`/resume`)                                                               |
| Ctrl+T                               | Next theme (`keys.themeNext`)                                                             |
| Ctrl+Q                               | Quit (`keys.quit`)                                                                        |
| Ctrl+Z                               | Suspend to the shell, `fg` resumes; in the composer only when empty (`keys.suspend`)      |
| Ctrl+B                               | Toggle the left sidebar                                                                   |
| Ctrl+Alt+B                           | Toggle the right sidebar                                                                  |
| F6, Shift+F6                         | Next, previous region                                                                     |
| Ctrl+E                               | Expand the last tool card                                                                 |
| Alt+T                                | Collapse or expand the todo list                                                          |
| Alt+Shift+T                          | Collapse or expand the current todo phase                                                 |
| Ctrl+End                             | Jump to the live end of the transcript                                                    |
| Alt+Shift+P                          | Turn plan mode on or off, as `/plan` does (`keys.planToggle`)                             |
| Alt+E                                | Edit the draft in `$VISUAL` or `$EDITOR` (`keys.editDraft`)                               |
| Alt+Shift+E                          | Edit your last message (`/edit`; it was Alt+E before Alt+E opened the draft in an editor) |
| Ctrl+Home                            | Scroll to the first message (`keys.scrollTop`)                                            |
| PageUp, PageDown                     | Scroll a page, also while typing (`keys.scrollPageUp`, `keys.scrollPageDown`)             |
| Alt+Shift+Up, Alt+Shift+Down         | Scroll the conversation a step (`keys.scrollLineUp`, `keys.scrollLineDown`)               |
| Alt+Shift+PageUp, Alt+Shift+PageDown | Scroll half a page (`keys.scrollHalfPageUp`, `keys.scrollHalfPageDown`)                   |
| Alt+G                                | Open lazygit (`keys.lazygit`)                                                             |
| Alt+V                                | Open Neovim on the latest file touched (`keys.nvim`)                                      |
| Alt+Shift+F                          | Pane full screen on or off (`keys.paneFullscreen`)                                        |
| Alt+A                                | Open a subagent's live view (`keys.agents`)                                               |
| Ctrl+\                               | Leave pane focus, back to the composer                                                    |
| Shift+F10, Menu                      | Context menu of the focused or hovered item (`keys.contextMenu`, `keys.contextMenuAlt`)   |

Approvals (while a request waits above the composer):

| Key    | Answer                 |
| ------ | ---------------------- |
| Alt+W  | Allow once             |
| Alt+Y  | Allow for this session |
| Ctrl+G | Always allow           |
| Ctrl+X | Deny                   |

Alt+O also allows once; Konsole takes that chord for its own menu, so use Alt+W there.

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

- The key binding editor on the settings page (`editors.keyKeymap`, Alt+K there): choose an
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

The ids are listed in [commands](actions.md). A `keys` that is not a list of names is reported
with its setting and skipped; a chord the engine cannot read stops the launch with the reason.

The six _global_ chords also have their own settings (`keys.themeNext`, `keys.quit`, `keys.agents`,
`keys.lazygit`, `keys.nvim`, `keys.paneFullscreen`); changing those needs a restart, and a
rebinding in `actions.keymap` takes precedence.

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
default, then a core action beats a package's, then the action id decides. Each conflict is
reported as one line naming the winner (`key ctrl+x is claimed by a, b; a wins ...`) and the
loser simply does not get the key. The same rule settles slash names.

### Keys the terminal keeps

No default chord is one that Ghostty or Rex keeps for itself: Ctrl+P and Ctrl+Shift+P (Rex),
Ctrl+Tab and Ctrl+Shift+Tab (tabs), Ctrl+Shift+Up and Ctrl+Shift+Down (Rex moves tabs),
Alt+Left and Alt+Right (word jumps) and every Super/Cmd chord. The palette moved from Ctrl+P to
Ctrl+K, the session library's preview from Ctrl+P to Alt+P, and the emacs preset no longer binds
Ctrl+P (scroll up stays on Alt+Shift+Up). Shift with an arrow, PageUp, PageDown, Home or End is
only taken by Ghostty while text is selected with the mouse.

## Key-less actions

Some actions have no default key and are reached from the palette or by command; bind them in
`actions.keymap` if you want a key: `settings.open` already has Ctrl+,, but for example
`memory.open`, `grants.open`, `extensions.open`, `mcp.open`, `skills.open`, `usage.open` and
`session.compact` have none.
