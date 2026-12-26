/**
 * Text on its way to a terminal from outside the interface, where no renderer stands between it
 * and the terminal. A pipe or a file gets the bytes exactly: scripts depend on them.
 */

// Every control except newline and tab (C0, DEL, C1), the line separators and the bidi controls.
const UNSAFE = /(?![\n\t])[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu;

const visible = (char: string): string => {
  const code = char.codePointAt(0) ?? 0;
  const hex = code.toString(16).toUpperCase();
  return code <= 0xff ? `\\x${hex.padStart(2, "0")}` : `\\u{${hex}}`;
};

/** `text` with each unsafe character shown as what it is; CRLF becomes a newline. */
export const terminalSafe = (text: string): string =>
  text.replace(/\r\n/gu, "\n").replace(UNSAFE, visible);

type Stream = Pick<NodeJS.WriteStream, "isTTY" | "write">;

/** Writes to `stream`, cleaned while it is a terminal. `red` paints the line after cleaning it. */
export function safeWriter(stream: () => Stream): (text: string, red?: boolean) => void {
  // A chunk ending in CR waits: its newline may open the next one.
  let held = "";
  return (text, red = false) => {
    const target = stream();
    let out = text;
    if (target.isTTY) {
      const joined = held + text;
      held = joined.endsWith("\r") ? "\r" : "";
      out = terminalSafe(held === "" ? joined : joined.slice(0, -1));
    }
    if (red) out = `\u001b[31m${out.replace(/\n$/u, "")}\u001b[0m${out.endsWith("\n") ? "\n" : ""}`;
    target.write(out);
  };
}

export const writeStdout = safeWriter(() => process.stdout);
export const writeStderr = safeWriter(() => process.stderr);
