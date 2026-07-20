/**
 * jardopi-osc/osc — pure builders for the terminal control sequences.
 *
 * Every function returns a raw OSC (Operating System Command) escape string and
 * nothing else: no I/O, no clock, no env. A terminal that understands the
 * sequence acts on it (opens a link, drops a scrollback mark, moves the taskbar
 * progress); one that does not silently ignores it. None of these bytes occupy a
 * cell on the screen grid, so emitting them mid-render never disturbs the TUI
 * layout. They are control sequences, not glyphs — the CLAUDE.md glyph policy
 * exempts them.
 *
 * Framing: OSC opens with ESC then 0x5d, and a sequence ends with either ST
 * (ESC then 0x5c) or BEL. OSC 8 and OSC 133 use ST (the modern, unambiguous
 * terminator); OSC 9;4 uses BEL, the terminator its ConEmu / Windows Terminal
 * lineage expects. The control bytes are built with String.fromCharCode so the
 * source stays plain ASCII — no invisible byte can rot in the file or be
 * stripped by the formatter.
 */

/** ESC (0x1b) — the C0 escape that introduces a control sequence. */
const ESC = String.fromCharCode(0x1b);
/** BEL (0x07) — the OSC 9;4 lineage's terminator. */
const BEL = String.fromCharCode(0x07);
/** OSC introducer: ESC followed by 0x5d. */
const OSC = `${ESC}${String.fromCharCode(0x5d)}`;
/** String Terminator: ESC followed by 0x5c (backslash). */
const ST = `${ESC}${String.fromCharCode(0x5c)}`;

/**
 * OSC 8 hyperlink: render the text as a clickable link to `uri`. The empty
 * middle field is the (unused) id= params slot; the trailing "OSC 8 ; ; ST"
 * closes the link so following output is not swallowed into it.
 */
export function hyperlink(uri: string, text: string): string {
  return `${OSC}8;;${uri}${ST}${text}${OSC}8;;${ST}`;
}

/**
 * OSC 133;A — a fresh prompt/turn mark. Terminals that speak shell integration
 * (iTerm2, WezTerm, kitty, ...) let the user jump between these in scrollback.
 */
export function promptMark(): string {
  return `${OSC}133;A${ST}`;
}

/** OSC 133;C — output begins (the boundary between a turn's start and its body). */
export function outputMark(): string {
  return `${OSC}133;C${ST}`;
}

/**
 * OSC 133;D — the turn/command finished, carrying its exit status so the
 * terminal can flag a failed turn in the scrollback gutter. A non-integer or
 * negative code is clamped to a well-formed non-zero status.
 */
export function commandFinishedMark(exitCode: number): string {
  const code = Number.isInteger(exitCode) && exitCode >= 0 ? exitCode : 1;
  return `${OSC}133;D;${code}${ST}`;
}

/**
 * OSC 9;4 indeterminate progress (state 3) — the dock/taskbar/tab shows an
 * "in progress, no known total" pulse. Used for the span of a long agent run.
 */
export function progressIndeterminate(): string {
  return `${OSC}9;4;3;0${BEL}`;
}

/** OSC 9;4 remove progress (state 0) — clears the dock/taskbar indicator. */
export function progressClear(): string {
  return `${OSC}9;4;0;0${BEL}`;
}
