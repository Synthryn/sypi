const FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/u;
/** A table's header rule, or a thematic break. */
const RULE = /^(?=.*-{3})[\s|:-]+$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/u;
const ROW = /^\s*\|(.*)\|\s*$/u;

/** A line's words without the signs that only shape them. */
function inline(line: string): string {
  // Code spans keep what is in them.
  return line
    .split(/(`[^`]*`)/u)
    .map((part, at) =>
      at % 2 === 1
        ? part.slice(1, -1)
        : part
            .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
            .replace(/<((?:https?|mailto):[^>\s]+)>/gu, "$1")
            .replace(/(\*\*|__|~~)(?=\S)(.*?\S)\1/gu, "$2")
            // A sentence's end may fall between a pair of signs.
            .replace(/(^|\s)\*\*(?=\S)|(?<=[^\s*])\*\*(?=\s|$)/gu, "$1")
            .replace(/(?<![\w*\\])\*(?=[^\s*])([^*]*[^\s*\\])\*(?![\w*])/gu, "$1")
            .replace(/(?<![\w\\])_(?=[^\s_])([^_]*[^\s_\\])_(?!\w)/gu, "$1")
            .replace(/`/gu, "")
            .replace(/\\([!-/:-@[-`{-~])/gu, "$1"),
    )
    .join("");
}

function block(line: string): string {
  if (RULE.test(line)) return "";
  const cells = ROW.exec(line)?.[1];
  if (cells !== undefined)
    return `${cells
      .split(/(?<!\\)\|/u)
      .map((cell) => inline(cell).trim())
      .filter(Boolean)
      .join(", ")}.`;
  return inline(line.replace(/^\s*(?:(?:#{1,6}|>|[-*+])\s+)+/u, ""));
}

/**
 * The Markdown of `text` from `from` on, as words to be heard: no heading, emphasis, list, table or
 * link signs; code is kept as written and named where it starts and ends. What is before `from` was
 * said already and only tells whether that is inside code.
 */
export function spokenText(text: string, from = 0): string {
  const said: string[] = [];
  let fence: string | undefined;
  let start = 0;
  for (const line of text.split("\n")) {
    const end = start + line.length;
    const mark = FENCE.exec(line);
    const opens = mark !== null && fence === undefined;
    const closes = mark !== null && fence !== undefined && mark[1]?.startsWith(fence) === true;
    if (end > from) {
      const part = line.slice(Math.max(0, from - start));
      if (opens) said.push(mark[2] === "" ? "Code:" : `Code, ${mark[2]}:`);
      else if (closes) said.push("End of code.");
      else said.push(fence === undefined ? block(part) : part);
    }
    if (opens) fence = mark[1];
    else if (closes) fence = undefined;
    start = end + 1;
  }
  return said.join("\n").trim();
}
