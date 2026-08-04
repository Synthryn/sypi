# Multiplexers

Terminal multiplexers are not treated as a detection problem. The
environment-only detection helper that used to classify tmux, herdr and cmux
and publish pane ids and control sockets was removed as unused; there is no
`core/multiplexer` module in the product.

What remains is direct `$TMUX` handling in two places:

- **Inline images** are disabled under a multiplexer.
  `packages/tui/src/terminal-image.ts` sets `images: null` whenever `$TMUX` is
  set or `$TERM` starts with `tmux`, because image protocols are unreliable
  there. Hyperlinks are kept only when the attached client confirms it forwards
  them.

- **Modified keys** get a setup warning. Under `$TMUX`, interactive mode
  queries the server for `extended-keys` and `extended-keys-format`
  (`packages/coding-agent/src/modes/interactive/interactive-mode.ts`) and warns
  when they are off, since modified keys such as `shift+enter` need tmux 3.5
  with `extended-keys-format csi-u` (older tmux falls back to
  `modifyOtherKeys`).

No feature depends on a multiplexer being present, and no multiplexer is ever
launched on your behalf.
