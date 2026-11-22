import { type EditOutcome, refuse } from "./lines.ts";

const BLOCK = /<{7} SEARCH\r?\n([\s\S]*?)\r?\n={7}\r?\n([\s\S]*?)\r?\n?>{7} REPLACE/gu;

/** Applies search/replace blocks in order; each search text must occur exactly once. */
export function applySearchReplace(text: string, payload: string): EditOutcome {
  const blocks = [...payload.matchAll(BLOCK)];
  if (blocks.length === 0) return refuse("no SEARCH/REPLACE blocks found");
  const crlf = text.includes("\r\n");
  let current = crlf ? text.replaceAll("\r\n", "\n") : text;
  for (const [index, block] of blocks.entries()) {
    const search = (block[1] ?? "").replaceAll("\r\n", "\n");
    const replace = (block[2] ?? "").replaceAll("\r\n", "\n");
    const label = `block ${index + 1}`;
    if (search === "") return refuse(`${label} has an empty search text`);
    const first = current.indexOf(search);
    if (first === -1) return refuse(`${label} not found: the search text is not in the file`);
    if (current.indexOf(search, first + 1) !== -1) {
      return refuse(
        `${label} is ambiguous: the search text occurs more than once; include more surrounding lines`,
      );
    }
    current = current.slice(0, first) + replace + current.slice(first + search.length);
  }
  return { ok: true, text: crlf ? current.replaceAll("\n", "\r\n") : current };
}
