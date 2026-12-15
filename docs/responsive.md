# Small screens

SyPi follows the window it is in, so a phone terminal over SSH (40 to 60 columns) works like a
desktop one. Every threshold is a setting under Appearance > Small screens.

| Setting                                                                        | Does                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `responsive.autoCompact`, `compactBelowColumns`, `compactBelowRows`            | Compact density while the window is small; one row for an empty composer while it is short                                                                                                            |
| `responsive.narrowColumns`                                                     | Below this width rows stack, chords leave button labels, panes go under the conversation, the review lists files above the change, a full-screen page (Settings, the library) takes the header's rows |
| `responsive.composerHintColumns`, `composerKeyColumns`, `composerGaugeColumns` | Composer width where the quiet key hint appears, where Send and Stop get their key caps, and below which the context gauge is drawn short                                                             |
| `responsive.menuButton`, `menuLabel`                                           | A header button that opens the command palette: no key chord needed                                                                                                                                   |
| `responsive.panelsButton`, `panelsLabel`, `closeLabel`                         | A sidebar without room beside the conversation opens as a drawer from a header button                                                                                                                 |
| `responsive.loadMoreLabel`                                                     | The row at the end of a long list that shows its next rows                                                                                                                                            |

A dialog keeps the size it opened at while you type in it or move through it, and the highlighted row
of a list always scrolls into view.

`sidebar.left.toggle` and `sidebar.right.toggle` (Ctrl+B, Ctrl+Alt+B, or the palette) hide a
sidebar that fits and open one that does not as a drawer over the conversation.
