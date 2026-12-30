export interface CodeBlock {
  /** Lowercased first word of the info string; empty when absent. */
  readonly language: string;
  readonly code: string;
  /** The workspace file the block says it is for (fence info or the line above it); absent when it names none. */
  readonly path?: string | undefined;
}

/** A block with where its fences sit, so a text can be cut around it. */
interface Located extends CodeBlock {
  /** Line index of the opening and of the closing fence. */
  readonly open: number;
  readonly close: number;
  /** Where the text of the list item holding the fence starts; 0 outside a list. */
  readonly base: number;
  /** No closing fence yet: the text ends inside the block. */
  readonly unclosed: boolean;
}

/** What a text is made of, in order: prose to draw as markdown, and closed fenced blocks. */
export type Segment =
  | { readonly kind: "prose"; readonly text: string }
  | {
      readonly kind: "code";
      readonly block: CodeBlock;
      readonly index: number;
      /** The fence is still open (streaming): draw it as plain code, it is not a finished block. */
      readonly unclosed: boolean;
    };

const OPENING = /^( *)(`{3,}|~{3,})\s*([^\s`]*)([^`]*)$/u;
const LIST_ITEM = /^( *)(?:[-+*]|\d{1,9}[.)]) +(?=\S)/u;
const INFO_PATH = /(?:^|\s)(?:path|file|filename|title)=(?:"([^"]+)"|'([^']+)'|(\S+))/u;
const LINE_PATH =
  /(?:^|[\s*_])`([^`\s]+\.[A-Za-z0-9]+)`[*_]*\s*:?\s*$|^[*_#\s]*(?:(?:file|path)\s*:\s*)?[*_`]*([\w@~./-]+\.[A-Za-z0-9]+)[*_`]*\s*:?\s*$/iu;

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** The line without its first `width` spaces, or without all it has when there are fewer. */
const dedent = (line: string, width: number): string =>
  line.slice(Math.min(width, /^ */u.exec(line)?.[0].length ?? 0));

/** Markdown reads four spaces past the start of the surrounding text as text, not as a marker. */
const closes = (line: string, marker: string, base: number): boolean => {
  if (indentOf(line) > base + 3) return false;
  const trimmed = line.trim();
  return trimmed.length >= marker.length && trimmed === (marker[0] ?? "`").repeat(trimmed.length);
};

/** A relative path inside the workspace, or nothing: absolute, parent and address-like names are no hint. */
function relativePath(candidate: string | undefined): string | undefined {
  if (candidate === undefined) return undefined;
  const path = candidate.replace(/^\.\//u, "");
  if (path === "" || /^([/~]|[A-Za-z]:|[a-z]+:\/\/)/u.test(path)) return undefined;
  return path.split(/[\\/]/u).includes("..") ? undefined : path;
}

/** The file a fence names: `path=`/`file=`/`title=` in its info, `lang:path`, or the line just above it. */
function pathHint(
  lines: readonly string[],
  at: number,
  word: string,
  rest: string,
): string | undefined {
  const info = INFO_PATH.exec(rest);
  const fromInfo = info?.[1] ?? info?.[2] ?? info?.[3];
  const colon = word.indexOf(":");
  const fromWord = colon > 0 ? word.slice(colon + 1) : undefined;
  const above = [lines[at - 1], lines[at - 2]].find((line) => line?.trim() !== "");
  const named = above === undefined ? undefined : LINE_PATH.exec(above.trim());
  return relativePath(fromInfo ?? fromWord ?? named?.[1] ?? named?.[2]);
}

function scan(source: string, keepUnclosed: boolean): readonly Located[] {
  const lines = source.split("\n");
  const blocks: Located[] = [];
  /** Where the text of each open list item starts, outermost first. */
  const items: number[] = [];
  for (let cursor = 0; cursor < lines.length; cursor++) {
    const line = lines[cursor] ?? "";
    if (line.trim() === "") continue;
    const indent = indentOf(line);
    while ((items.at(-1) ?? 0) > indent) items.pop();
    const base = items.at(-1) ?? 0;
    if (indent > base + 3) continue;
    const item = LIST_ITEM.exec(line);
    if (item !== null) items.push(item[0].length);
    const opening = OPENING.exec(line);
    const marker = opening?.[2];
    if (marker === undefined) continue;
    let end = cursor + 1;
    while (end < lines.length && !closes(lines[end] ?? "", marker, base)) end++;
    const unclosed = end >= lines.length;
    if (unclosed && !keepUnclosed) continue;
    const word = opening?.[3] ?? "";
    blocks.push({
      language: (word.split(":")[0] ?? "").toLowerCase(),
      code: lines
        .slice(cursor + 1, end)
        .map((text) => dedent(text, indent))
        .join("\n"),
      path: pathHint(lines, cursor, word, opening?.[4] ?? ""),
      open: cursor,
      close: end,
      base,
      unclosed,
    });
    cursor = end;
  }
  return blocks;
}

const QUOTE = /^ {0,3}> ?/u;

/** Calls `each` with every run of quoted lines, one quote level off, and `rest` with the others. */
function quoteRuns(
  lines: readonly string[],
  each: (quoted: boolean, run: readonly string[]) => void,
): void {
  for (let from = 0; from < lines.length;) {
    const quoted = QUOTE.test(lines[from] ?? "");
    let to = from + 1;
    while (to < lines.length && QUOTE.test(lines[to] ?? "") === quoted) to++;
    const run = lines.slice(from, to);
    each(quoted, quoted ? run.map((line) => line.replace(QUOTE, "")) : run);
    from = to;
  }
}

/**
 * The closed fenced blocks of a markdown text, those inside quotes too, in order; an unclosed fence
 * (still streaming) is prose.
 */
export function codeBlocks(source: string): readonly CodeBlock[] {
  const lines = source.split("\n");
  const out: CodeBlock[] = [];
  let from = 0;
  const quoted = (to: number): void =>
    quoteRuns(lines.slice(from, to), (inQuote, run) => {
      if (inQuote) out.push(...codeBlocks(run.join("\n")));
    });
  for (const { open, close, language, code, path } of scan(source, false)) {
    quoted(open);
    out.push({ language, code, path });
    from = close + 1;
  }
  quoted(lines.length);
  return out;
}

/** A stretch of a text: prose, code to keep as written, or a quote with its own markers off. */
export interface Stretch {
  readonly code: boolean;
  readonly quoted?: true;
  readonly text: string;
}

/** The indented code in lines that hold no fence: four spaces past the surrounding text, after a blank line. */
function indented(lines: readonly string[], out: Stretch[]): void {
  const items: number[] = [];
  let from = 0;
  const prose = (to: number): void => {
    if (to > from) out.push({ code: false, text: lines.slice(from, to).join("\n") });
  };
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    if (line.trim() === "") continue;
    const indent = indentOf(line);
    while ((items.at(-1) ?? 0) > indent) items.pop();
    const width = (items.at(-1) ?? 0) + 4;
    if (indent >= width && (at === 0 || lines[at - 1]?.trim() === "")) {
      let end = at + 1;
      for (let next = end; next < lines.length; next++) {
        const later = lines[next] ?? "";
        if (later.trim() === "") continue;
        if (indentOf(later) < width) break;
        end = next + 1;
      }
      prose(at);
      const code = lines.slice(at, end).map((text) => dedent(text, width));
      out.push({ code: true, text: code.join("\n") });
      from = end;
      at = end - 1;
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item !== null) items.push(item[0].length);
  }
  prose(lines.length);
}

/** The whole text in order, code and quotes apart from the prose around them; an open fence runs to the end. */
export function proseAndCode(source: string): readonly Stretch[] {
  const lines = source.split("\n");
  const out: Stretch[] = [];
  let from = 0;
  const prose = (to: number): void =>
    quoteRuns(lines.slice(from, to), (quoted, run) => {
      if (quoted) out.push({ code: false, quoted, text: run.join("\n") });
      else indented(run, out);
    });
  for (const { open, close, code } of scan(source, true)) {
    prose(open);
    if (close > open + 1) out.push({ code: true, text: code });
    from = close + 1;
  }
  prose(lines.length);
  return out;
}

/**
 * `[name]: address "title"`, which makes `[name]` a link anywhere in the reply. Any other text after
 * the colon, or a footnote's `[^1]:`, is a line of the reply that must stay where it is.
 */
const DEFINITION =
  /^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*(?:<[^<>\n]*>|[^\s<]\S*)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*$/u;

/**
 * The text cut into prose and closed fenced blocks. An unclosed fence stays in the prose after the
 * last block, except while `streaming`: then it is a trailing code segment, so code reads as code
 * as it arrives.
 */
export function segments(source: string, streaming = false): readonly Segment[] {
  const lines = source.split("\n");
  const out: Segment[] = [];
  const blocks = scan(source, streaming);
  // Each part is parsed alone, so each gets the addresses the whole reply defines.
  const defined =
    blocks.length === 0
      ? []
      : lines.filter(
          (line, at) =>
            DEFINITION.test(line) && !blocks.some(({ open, close }) => at >= open && at <= close),
        );
  let from = 0;
  let base = 0;
  const prose = (to: number): void => {
    // The rest of a list item, cut off from its marker, would read as indented code.
    const part = lines.slice(from, to);
    const leaves = part.findIndex((line) => line.trim() !== "" && indentOf(line) < base);
    const inItem = leaves === -1 ? part.length : leaves;
    const text = part
      .map((line, at) => (at < inItem ? dedent(line, base) : line))
      .join("\n")
      .replace(/^\n+|\n+$/gu, "");
    if (text.trim() === "") return;
    const missing = text.includes("[") ? defined.filter((line) => !part.includes(line)) : [];
    out.push({
      kind: "prose",
      text: missing.length === 0 ? text : `${text}\n\n${missing.join("\n")}`,
    });
  };
  for (const [
    index,
    { open, close, base: next, language, code, path, unclosed },
  ] of blocks.entries()) {
    prose(open);
    out.push({ kind: "code", block: { language, code, path }, index: index + 1, unclosed });
    from = close + 1;
    base = next;
  }
  prose(lines.length);
  return out;
}

const sameBlock = (a: CodeBlock, b: CodeBlock): boolean =>
  a.language === b.language && a.code === b.code && a.path === b.path;

const sameSegment = (a: Segment | undefined, b: Segment): boolean => {
  if (a?.kind === "prose" && b.kind === "prose") return a.text === b.text;
  if (a?.kind !== "code" || b.kind !== "code") return false;
  return a.index === b.index && a.unclosed === b.unclosed && sameBlock(a.block, b.block);
};

/** `next` with every segment equal to the one before it at the same place replaced by that one. */
export function keepSegments(
  previous: readonly Segment[],
  next: readonly Segment[],
): readonly Segment[] {
  return next.map((segment, at) => {
    const kept = previous[at];
    return kept !== undefined && sameSegment(kept, segment) ? kept : segment;
  });
}

/** A shell block's command: a leading `$ ` prompt on every line is not part of it. */
export function commandOf(code: string): string {
  const lines = code.split("\n").filter((line) => line.trim() !== "");
  const prompted = lines.length > 0 && lines.every((line) => /^\s*\$ /u.test(line));
  return (prompted ? code.replace(/^(\s*)\$ /gmu, "$1") : code).trim();
}
