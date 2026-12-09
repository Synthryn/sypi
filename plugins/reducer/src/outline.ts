/**
 * Outline of a printed source file: signatures and structure stay, long bodies become a marker
 * naming the elided output lines. The raw output is untouched; the marker's numbers are output
 * lines, so the model can page exactly those from `@out/<call id>`.
 */
export type OutlineLevel = "default" | "aggressive";

/** Programs that print a file's text as it is (the output starts at the file's top for `head`). */
export const PRINTERS: readonly (string | undefined)[] = ["cat", "head", "sed", "bat"];
/** Shorter output is shown whole. */
const MIN_LINES = 40;
/** A body at most this long stays; `aggressive` elides every body. */
const KEEP_BODY = { default: 8, aggressive: 0 } as const;
/** A comment block longer than this collapses to its first line (`aggressive` only). */
const KEEP_COMMENT = 2;

const CONTROL = /^\s*(?:\}\s*)?(?:if|for|while|switch|else|catch|try|do|finally|elif|with)\b/u;
const BRACE_FUNCTION = /(?:\)[^{};]*|=>\s*)\{\s*$/u;
const PY_DEF = /^(\s*)(?:async\s+)?def\s/u;
const COMMENT = /^\s*(?:\/\/|\/\*|\*|#)/u;
// shortcut: strings and comments are blanked per line, so a brace inside a multi-line string or
// block comment can misplace a body; the marker still names exact lines to re-read.
const STRINGS = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/gu;
const braces = (row: string): string =>
  COMMENT.test(row) ? "" : row.replace(STRINGS, '""').replace(/\/\/.*$/u, "");
const net = (row: string): number => {
  const code = braces(row);
  return (code.match(/\{/gu)?.length ?? 0) - (code.match(/\}/gu)?.length ?? 0);
};
const indent = (row: string): number => row.length - row.trimStart().length;

/** Index of the line that closes the block the `open` line starts, or `rows.length`. */
function closeBrace(rows: readonly string[], open: number): number {
  let depth = net(rows[open] ?? "");
  for (let at = open + 1; at < rows.length; at++) {
    depth += net(rows[at] ?? "");
    if (depth <= 0) return at;
  }
  return rows.length;
}

/** End (exclusive) of the indented body that follows the signature ending on line `sig`. */
function closeIndent(rows: readonly string[], sig: number, base: number): number {
  let end = sig + 1;
  for (let at = sig + 1; at < rows.length; at++) {
    const row = rows[at] ?? "";
    if (row.trim() === "") continue;
    if (indent(row) <= base) break;
    end = at + 1;
  }
  return end;
}

/** The line where a Python signature starting at `from` ends (a trailing colon), within a few lines. */
function signatureEnd(rows: readonly string[], from: number): number {
  for (let at = from; at < Math.min(rows.length, from + 12); at++)
    if (/:\s*(?:#.*)?$/u.test(rows[at] ?? "")) return at;
  return from;
}

/** The marker for the elided lines `from+1`..`to` (one-based, inclusive). */
const marker = (pad: string, from: number, to: number): string =>
  `${pad}… lines ${from + 1}-${to} elided`;

/** The outlined rows of source text, or undefined when it is not source, short, or nothing elides. */
export function outline(text: string, level: OutlineLevel): string[] | undefined {
  const rows = text.replace(/\n$/u, "").split("\n");
  if (rows.length < MIN_LINES) return undefined;
  const python = rows.some((row) => /^\s*(?:async\s+)?(?:def|class)\s+\w.*:\s*$/u.test(row));
  const braced = rows.filter((row) => /\{\s*$/u.test(row)).length >= 3;
  if (!python && !braced) return undefined;
  const keep = KEEP_BODY[level];
  const out: string[] = [];
  let elided = false;
  const skip = (from: number, to: number, pad: string) => {
    out.push(marker(pad, from, to));
    elided = true;
  };
  const show = (at: number) => out.push(`${at + 1}: ${rows[at] ?? ""}`);
  for (let at = 0; at < rows.length;) {
    const row = rows[at] ?? "";
    if (level === "aggressive" && COMMENT.test(row)) {
      let end = at;
      while (end < rows.length && COMMENT.test(rows[end] ?? "")) end++;
      if (end - at > KEEP_COMMENT) {
        show(at);
        skip(at + 1, end, " ".repeat(indent(row)));
        at = end;
        continue;
      }
    }
    if (python) {
      const def = PY_DEF.exec(row);
      if (def) {
        const sig = signatureEnd(rows, at);
        const end = closeIndent(rows, sig, (def[1] ?? "").length);
        for (let line = at; line <= sig; line++) show(line);
        if (end - sig - 1 > keep) skip(sig + 1, end, " ".repeat((def[1] ?? "").length + 4));
        else for (let line = sig + 1; line < end; line++) show(line);
        at = end;
        continue;
      }
    } else if (!CONTROL.test(row) && BRACE_FUNCTION.test(braces(row)) && net(row) > 0) {
      const close = closeBrace(rows, at);
      show(at);
      if (close - at - 1 > keep) {
        skip(at + 1, close, " ".repeat(indent(row) + 2));
        at = close;
      } else at++;
      continue;
    }
    show(at);
    at++;
  }
  return elided ? out : undefined;
}
