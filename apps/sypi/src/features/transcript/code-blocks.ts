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

const OPENING = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)([^`]*)$/u;
const INFO_PATH = /(?:^|\s)(?:path|file|filename|title)=(?:"([^"]+)"|'([^']+)'|(\S+))/u;
const LINE_PATH =
  /(?:^|[\s*_])`([^`\s]+\.[A-Za-z0-9]+)`[*_]*\s*:?\s*$|^[*_#\s]*(?:(?:file|path)\s*:\s*)?[*_`]*([\w@~./-]+\.[A-Za-z0-9]+)[*_`]*\s*:?\s*$/iu;

const closes = (line: string, marker: string): boolean => {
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
  for (let cursor = 0; cursor < lines.length; cursor++) {
    const opening = OPENING.exec(lines[cursor] ?? "");
    const marker = opening?.[1];
    if (marker === undefined) continue;
    let end = cursor + 1;
    while (end < lines.length && !closes(lines[end] ?? "", marker)) end++;
    const unclosed = end >= lines.length;
    if (unclosed && !keepUnclosed) continue;
    const word = opening?.[2] ?? "";
    blocks.push({
      language: (word.split(":")[0] ?? "").toLowerCase(),
      code: lines.slice(cursor + 1, end).join("\n"),
      path: pathHint(lines, cursor, word, opening?.[3] ?? ""),
      open: cursor,
      close: end,
      unclosed,
    });
    cursor = end;
  }
  return blocks;
}

/** The closed fenced blocks of a markdown text, in order; an unclosed fence (still streaming) is prose. */
export function codeBlocks(source: string): readonly CodeBlock[] {
  return scan(source, false).map(({ language, code, path }) => ({ language, code, path }));
}

/**
 * The text cut into prose and closed fenced blocks. An unclosed fence stays in the prose after the
 * last block, except while `streaming`: then it is a trailing code segment, so code reads as code
 * as it arrives.
 */
export function segments(source: string, streaming = false): readonly Segment[] {
  const lines = source.split("\n");
  const out: Segment[] = [];
  let from = 0;
  const prose = (to: number): void => {
    const text = lines
      .slice(from, to)
      .join("\n")
      .replace(/^\n+|\n+$/gu, "");
    if (text.trim() !== "") out.push({ kind: "prose", text });
  };
  for (const [index, { open, close, language, code, path, unclosed }] of scan(
    source,
    streaming,
  ).entries()) {
    prose(open);
    out.push({ kind: "code", block: { language, code, path }, index: index + 1, unclosed });
    from = close + 1;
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
