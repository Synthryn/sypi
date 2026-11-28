import type { Language } from "./languages.ts";

export interface Lines {
  readonly code: number;
  readonly comment: number;
  readonly blank: number;
}

/**
 * Splits a file's lines into code, comment and blank. A line with any code on it is code, even
 * when a comment follows. Strings are followed within one line only, so a string that spans lines
 * hides a comment marker inside it at worst once.
 */
export function countLines(text: string, language: Language): Lines {
  let code = 0;
  let comment = 0;
  let blank = 0;
  const rows = text.split("\n");
  if (rows.at(-1) === "") rows.pop();
  let closing: string | undefined;
  for (const raw of rows) {
    if (raw.trim() === "") {
      blank += 1;
      continue;
    }
    let hasCode = false;
    let hasComment = false;
    let quote = "";
    let at = 0;
    while (at < raw.length) {
      if (closing !== undefined) {
        hasComment = true;
        const end = raw.indexOf(closing, at);
        if (end < 0) break;
        at = end + closing.length;
        closing = undefined;
        continue;
      }
      const char = raw.charAt(at);
      if (quote !== "") {
        hasCode = true;
        if (char === "\\") at += 1;
        else if (char === quote) quote = "";
        at += 1;
        continue;
      }
      if (char === " " || char === "\t" || char === "\r") {
        at += 1;
        continue;
      }
      if (language.line.some((marker) => raw.startsWith(marker, at))) {
        hasComment = true;
        break;
      }
      const block = language.block.find(
        (pair) => raw.startsWith(pair.open, at) && (pair.doc !== true || !hasCode),
      );
      if (block !== undefined) {
        hasComment = true;
        closing = block.close;
        at += block.open.length;
        continue;
      }
      hasCode = true;
      if (language.quotes.includes(char)) quote = char;
      at += 1;
    }
    if (hasCode) code += 1;
    else if (hasComment) comment += 1;
    else blank += 1;
  }
  return { code, comment, blank };
}
