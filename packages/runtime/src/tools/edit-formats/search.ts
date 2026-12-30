import { type EditOptions, type EditOutcome, refuse, similarWindows, squash } from "./lines.ts";

// Blanks after a marker are forgiven; the search text itself still says which place is meant. The
// end marker starts its line, or the blanks before it would be written into the file.
const BLOCK =
  /<{7} SEARCH[ \t]*\r?\n([\s\S]*?)\r?\n={7}[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?(?<![^\n])>{7} REPLACE/gu;

// Anything left outside the blocks that looks like a marker, indented or cut short, is a block lost.
const MARKER = /^[ \t]*(?:<{4,}|>{4,}|={4,}[ \t]*\r?$)/mu;
const BLOCK_MARKER = /^(?:<{7} SEARCH|>{7} REPLACE|={7}[ \t]*\r?$)/mu;
// Nothing at all between the separator and the end marker, as opposed to one blank line.
const DELETION = /\n={7}[ \t]*\r?\n>{7} REPLACE$/u;

/** Applies search/replace blocks in order; each search text must occur exactly once. */
export function applySearchReplace(
  text: string,
  payload: string,
  options: EditOptions = {},
): EditOutcome {
  const blocks = [...payload.matchAll(BLOCK)];
  if (blocks.length === 0)
    return refuse(
      "no SEARCH/REPLACE blocks found: send `<<<<<<< SEARCH`, the existing lines, `=======`, the new lines, `>>>>>>> REPLACE`, each marker on its own line",
    );
  // A missing or misspelt marker would otherwise drop a block or write markers into the file.
  if (
    MARKER.test(payload.replaceAll(BLOCK, "")) ||
    blocks.some((block) => BLOCK_MARKER.test(block[1] ?? "") || BLOCK_MARKER.test(block[2] ?? ""))
  )
    return refuse(
      "malformed SEARCH/REPLACE payload: a marker is outside a complete block or inside one; each block is `<<<<<<< SEARCH`, `=======`, `>>>>>>> REPLACE` in that order, and no text in it may be a marker line",
    );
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
        // Placed by similarity: the file's own lines must match the search apart from whitespace,
        // and the replacement is spliced in untouched.
        const covered = lines.slice(at, at + wanted.length);
        if (covered.some((line, i) => squash(line) !== squash(wanted[i] as string)))
          return refuse(
            `${label} does not apply: the file differs from the search text by more than whitespace`,
          );
        // Lines the replacement shares with either end of the search stay the file's own.
        const into = replace.split("\n");
        let head = 0;
        while (head < wanted.length && head < into.length && wanted[head] === into[head]) head++;
        let tail = 0;
        while (
          tail < wanted.length - head &&
          tail < into.length - head &&
          wanted[wanted.length - 1 - tail] === into[into.length - 1 - tail]
        )
          tail++;
        const offset = (line: number) =>
          lines.slice(0, line).reduce((sum, row) => sum + row.length + 1, 0);
        const middle = into.slice(head, into.length - tail).join("\n");
        const kept = wanted.length - head - tail;
        const changed = into.length - head - tail;
        if (kept > 0) {
          first = offset(at + head);
          length = lines.slice(at + head, at + head + kept).join("\n").length;
          // A pure deletion takes its lines' newline with them, as the exact match would.
          if (changed === 0) {
            if (at + head + kept < lines.length) length += 1;
            else if (first > 0) {
              first -= 1;
              length += 1;
            }
          }
          current = current.slice(0, first) + middle + current.slice(first + length);
        } else if (changed === 0) continue;
        else if (head > 0) {
          first = offset(at + head) - 1;
          current = current.slice(0, first) + "\n" + middle + current.slice(first);
        } else {
          first = offset(at);
          current = current.slice(0, first) + middle + "\n" + current.slice(first);
        }
        continue;
      }
    } else if (first !== -1 && current.indexOf(search, first + 1) !== -1) {
      return refuse(
        `${label} is ambiguous: the search text occurs more than once; include more surrounding lines`,
      );
    }
    if (first === -1) return refuse(`${label} not found: the search text is not in the file`);
    // Deleted whole lines take their line break with them.
    const end = first + length;
    if (
      DELETION.test(block[0]) &&
      (first === 0 || current[first - 1] === "\n") &&
      (end === current.length || current[end] === "\n")
    ) {
      if (end < current.length) length += 1;
      else if (first > 0) {
        first -= 1;
        length += 1;
      }
    }
    current = current.slice(0, first) + replace + current.slice(first + length);
  }
  return { ok: true, text: crlf ? current.replaceAll("\n", "\r\n") : current };
}
