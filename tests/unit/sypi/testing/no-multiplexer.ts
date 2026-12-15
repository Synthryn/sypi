// Tests that want a multiplexer name it through the mux dependencies, never through the host's own.
// Nor does the host terminal leak in: its markers pick the keyboard protocol and graphics route.
const HOST =
  /^(TMUX|STY$|ZELLIJ|HERDR_|CMUX_|REX_|TERM_PROGRAM|KITTY_WINDOW_ID$|GHOSTTY_|WEZTERM_|ITERM_SESSION_ID$|ALACRITTY_SOCKET$|WT_SESSION$|KONSOLE_VERSION$|VTE_VERSION$)/u;
for (const name of Object.keys(process.env).filter((key) => HOST.test(key))) {
  Reflect.deleteProperty(process.env, name);
}
