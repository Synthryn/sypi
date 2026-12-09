/** SyTUI draws every cell again on a resize, SIGWINCH included; a remount would too but leaves the tty cooked, so a typed Ctrl+C would be a SIGINT. */
export const redraw = (): void => void process.emit("SIGWINCH");
