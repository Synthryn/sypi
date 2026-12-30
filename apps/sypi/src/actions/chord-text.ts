const NAMES: Readonly<Record<string, string>> = {
  escape: "Esc",
  pageup: "PgUp",
  pagedown: "PgDn",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
};

const formatStroke = (stroke: string): string =>
  stroke
    .split("+")
    .map((part) => NAMES[part.toLowerCase()] ?? `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join("+");

/** The one spelling of a key on screen: `ctrl+shift+p` as `Ctrl+Shift+P`; a space parts the strokes of a sequence. */
export const formatChord = (chord: string): string => chord.split(" ").map(formatStroke).join(" ");
