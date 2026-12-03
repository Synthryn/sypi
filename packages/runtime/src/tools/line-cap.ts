const DEFAULT_MAX_LINE_CHARS = 2000;
const MAX_LINE_CHARS_RANGE = { min: 80, max: 100_000 } as const;

let maxLine = DEFAULT_MAX_LINE_CHARS;

/** Longest line, in characters, that file reads, search results and command output show; set once at start. */
export function setMaxLineChars(chars: number): void {
  if (
    !Number.isSafeInteger(chars) ||
    chars < MAX_LINE_CHARS_RANGE.min ||
    chars > MAX_LINE_CHARS_RANGE.max
  )
    throw new RangeError(
      `line limit must be ${MAX_LINE_CHARS_RANGE.min} to ${MAX_LINE_CHARS_RANGE.max} characters`,
    );
  maxLine = chars;
}

export function maxLineChars(): number {
  return maxLine;
}

/** One line cut to the limit, ending in a marker that says how many characters were left out. */
export function capLine(line: string): string {
  if (line.length <= maxLine) return line;
  let end = maxLine;
  // Never split a surrogate pair.
  const unit = line.charCodeAt(end - 1);
  if (unit >= 0xd800 && unit <= 0xdbff) end -= 1;
  return `${line.slice(0, end)}… [${line.length - end} more characters]`;
}

/** Cuts every line of `text` over the limit; `separator` is what ends a line in this text. */
export function capLines(text: string, separator = "\n"): string {
  // No line is longer than the whole text.
  if (text.length <= maxLine) return text;
  let out = "";
  let changed = false;
  let from = 0;
  for (;;) {
    const at = text.indexOf(separator, from);
    const line = text.slice(from, at === -1 ? undefined : at);
    const capped = capLine(line);
    if (capped !== line) changed = true;
    out += capped;
    if (at === -1) break;
    out += separator;
    from = at + separator.length;
  }
  return changed ? out : text;
}
