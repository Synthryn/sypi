/** One text element holds at most 64 KiB, and so does all text painted in one frame. */
const PIECE = 8 * 1024;
/** A stretch that cannot wrap is painted whole on its row, so a screen of them must fit in one frame. */
export const UNBROKEN = 512;

/** One line cut after spaces into pieces of at most `most` characters; joined they are the line. */
export function cutLine(line: string, most = PIECE): readonly string[] {
  if (line.length <= most) return [line];
  const parts: string[] = [];
  for (let from = 0; from < line.length;) {
    let to = Math.min(line.length, from + most);
    if (to < line.length) {
      const space = line.lastIndexOf(" ", to - 1);
      if (space > from) to = space + 1;
      else {
        to = Math.min(to, from + UNBROKEN);
        const last = line.charCodeAt(to - 1);
        // Never between the two halves of one character.
        if (last >= 0xd800 && last <= 0xdbff) to--;
      }
    }
    parts.push(line.slice(from, to));
    from = to;
  }
  return parts;
}

/** A text as pieces of whole lines, each at most 8 KiB characters; a longer line is cut. */
export function textPieces(text: string): readonly string[] {
  if (text.length <= PIECE) return [text];
  const out: string[] = [];
  let part: string[] = [];
  let size = 0;
  for (const line of text.split("\n").flatMap((whole) => cutLine(whole))) {
    if (part.length > 0 && size + line.length + 1 > PIECE) {
      out.push(part.join("\n"));
      part = [];
      size = 0;
    }
    part.push(line);
    size += line.length + 1;
  }
  out.push(part.join("\n"));
  return out;
}

/** Markdown with its long lines cut into paragraphs; fenced code gets shorter lines. */
export function splitLong(text: string): string {
  if (text.length <= PIECE) return text;
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/u.test(line)) fenced = !fenced;
      return fenced ? cutLine(line, UNBROKEN).join("\n") : cutLine(line).join("\n\n");
    })
    .join("\n");
}

/** Code with its long lines cut, for drawing only: what is copied or saved keeps the original. */
export const cutCode = (code: string): string =>
  code.length <= UNBROKEN
    ? code
    : code
        .split("\n")
        .flatMap((line) => cutLine(line, UNBROKEN))
        .join("\n");

/** The start of a text for a row that shows one line and truncates: far more than any row holds. */
export const rowStart = (text: string): string => text.slice(0, 1024);
