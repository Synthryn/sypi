// Tests that want a multiplexer name it through the mux dependencies, never through the host's own.
const HOST = /^(TMUX|STY$|ZELLIJ|HERDR_|CMUX_|REX_)/u;
for (const name of Object.keys(process.env).filter((key) => HOST.test(key))) {
  Reflect.deleteProperty(process.env, name);
}
