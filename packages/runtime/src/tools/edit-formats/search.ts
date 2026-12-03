import { type EditOptions, type EditOutcome, refuse, similarWindows } from "./lines.ts";

const BLOCK = /<{7} SEARCH\r?\n([\s\S]*?)\r?\n={7}\r?\n([\s\S]*?)\r?\n?>{7} REPLACE/gu;

/** Applies search/replace blocks in order; each search text must occur exactly once. */
export function applySearchReplace(
  text: string,
  payload: string,
  options: EditOptions = {},
): EditOutcome {
  const blocks = [...payload.matchAll(BLOCK)];
  if (blocks.length === 0) return refuse("no SEARCH/REPLACE blocks found");
  const crlf = text.includes("\r\n");
  let current = crlf ? text.replaceAll("\r\n", "\n") : text;
  for (const [index, block] of blocks.entries()) {
    const search = (block[1] ?? "").replaceAll("\r\n", "\n");
    const replace = (block[2] ?? "").replaceAll("\r\n", "\n");
    const label = `block ${index + 1}`;
    if (search === "") return refuse(`${label} has an empty search text`);
    let first = current.indexOf(search);
    let length = search.length;
    if (first === -1 && options.fuzzy) {
      const lines = current.split("\n");
      const wanted = search.split("\n");
      const windows = similarWindows(lines, wanted, options.fuzzy.threshold);
      if (windows.length > 1) {
        return refuse(
          `${label} is ambiguous: ${windows.length} places match it apart from whitespace; include more surrounding lines`,
        );
      }
      const at = windows[0];
      if (at !== undefined) {
        const covered = lines.slice(at, at + wanted.length);
        first = lines.slice(0, at).reduce((sum, line) => sum + line.length + 1, 0);
        length = covered.reduce((sum, line) => sum + line.length, 0) + covered.length - 1;
      }
    } else if (first !== -1 && current.indexOf(search, first + 1) !== -1) {
      return refuse(
        `${label} is ambiguous: the search text occurs more than once; include more surrounding lines`,
      );
    }
    if (first === -1) return refuse(`${label} not found: the search text is not in the file`);
    current = current.slice(0, first) + replace + current.slice(first + length);
  }
  return { ok: true, text: crlf ? current.replaceAll("\n", "\r\n") : current };
}
