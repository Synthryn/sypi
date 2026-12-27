/**
 * The runtime stores control characters as the six characters `\u00XX`. These decode them for
 * drawing only; the stored text is untouched. A file that holds those six letters is decoded too.
 */
const STORED = /\\u00([01][0-9a-f]|7f)/gu;
// One drawn character with the escape sequences ahead of it, or the sequences left at the end.
const CELL =
  // oxlint-disable-next-line no-control-regex -- terminal escape bytes are what is matched
  /((?:\u001b(?:\[[0-9;:?]*[\u0040-\u007e]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[ -/]+[0-~]|[@-Z\\-_]))*)([^\u001b]|$)/gu;
// oxlint-disable-next-line no-control-regex -- erase-line
const ERASE_LINE = /^\u001b\[[02]?K/u;
// oxlint-disable-next-line no-control-regex -- every control but tab, line feed, return and escape
const UNDRAWN = /[\u0000-\u0008\u000b\u000c\u000e-\u001a\u001c-\u001f\u007f]/gu;

/** What a terminal would leave on a line after its carriage returns, keeping colour codes. */
function foldReturns(line: string): string {
  const cells: string[] = [];
  let trailing = "";
  for (const part of line.split("\r")) {
    if (ERASE_LINE.test(part)) cells.length = 0;
    let at = 0;
    for (const [, codes = "", char = ""] of part.matchAll(CELL)) {
      if (char === "") trailing += codes;
      else cells[at++] = codes + char;
    }
  }
  return cells.join("") + trailing;
}

/** Printed text as a terminal would show it, or one line saying that it is not text. */
export function terminalText(stored: string): string {
  const text = stored.replace(STORED, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  if (text.includes("\u0000"))
    return `binary output · ${new TextEncoder().encode(text).length} bytes`;
  return text
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => (line.includes("\r") ? foldReturns(line) : line))
    .join("\n")
    .replace(UNDRAWN, "");
}
