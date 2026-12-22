# Panes and split view

Programs beside the conversation and a second session beside it.

- **lazygit** (`panes.lazygit.open`, `alt+g`) and **Neovim** (`panes.nvim.open`, `alt+v`; `path` or `path:line` as the argument) open on the client's terminal surface, one tab each, with full screen, next tab, close and restart. The program, its arguments and its folder are your settings under **Settings > Panes** (`panes.kinds.<kind>`); this package only names the kind and may pass a file, so it can never run a command of its own. Closing a pane, switching session or `/cd` ends its process group.
- **Split view** (`/split`, `split.toggle`) shows another session read only beside the conversation, with `split.pick`, `split.wider`, `split.narrower` and `split.swap`.

This package runs no program of its own and asks for no permission. It declares two terminals in its manifest (`clientSurfaces`). Turn it off and every pane it opened is ended, the split closes and its actions leave the palette, the slash line and the keymap editor; turn it on and they return without a restart, with any keys you rebound. The code behind them loads the first time one runs.

## Install

```sh
sypi --plugin install panes
```

Or open `/plugins` in a session, choose **Panes and split view**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.
