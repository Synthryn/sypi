import type { CatalogueComponent } from "./component-types.ts";
import { segmentUnicode } from "@sytui/core";
import {
  Text as NativeText,
  View as NativeView,
  type StyleClassName,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";

import { cells, fraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";

/** Text retained by one code surface before it is projected into rows. */
export const MAX_CODE_BLOCK_SOURCE_LENGTH = 1_000_000;
/** Maximum visible source rows admitted by the code surface. */
export const MAX_CODE_BLOCK_LINES = 4_096;
/** Maximum syntax tokens admitted by one code surface. */
export const MAX_CODE_BLOCK_TOKENS = 16_384;
/** Maximum text retained by an individual syntax token. */
export const MAX_CODE_TOKEN_LENGTH = 16_384;
export const CODE_TRUNCATION_MARKER = "code: content truncated";

export type CodeTokenKind =
  | "plain"
  | "comment"
  | "keyword"
  | "string"
  | "number"
  | "operator"
  | "punctuation"
  | "function";

/** A renderer-neutral, terminal-safe syntax token. */
export interface CodeToken {
  readonly kind: CodeTokenKind;
  readonly text: string;
  /** Optional theme utility for providers that need a token-specific palette. */
  readonly className?: StyleClassName;
}

/** Bounded context supplied to every line-level highlighter invocation. */
export interface CodeHighlighterContext {
  readonly language?: string;
  readonly lineIndex: number;
  readonly maxTokens: number;
  readonly maxTokenLength: number;
}

/**
 * A line-level highlighter provider. Providers return all source text exactly
 * once as tokens; HTML, ANSI escapes, and multiline tokens are not accepted.
 */
export type CodeHighlighter = (
  line: string,
  context: CodeHighlighterContext,
) => readonly CodeToken[];

const CODE_HIGHLIGHTER_LIMIT_CODE = "sytui-code-highlighter-limit";

class CodeHighlighterLimitError extends RangeError {
  readonly code = CODE_HIGHLIGHTER_LIMIT_CODE;

  constructor(message: string) {
    super(message);
    this.name = "CodeHighlighterLimitError";
  }
}

export interface CodeBlockProps extends UICommonProps {
  readonly code: string;
  readonly language?: string;
  readonly label?: string;
  readonly maxLines?: number;
  /** The caller already discarded source that cannot be retained. */
  readonly truncated?: boolean;
  /** Optional bounded line highlighter; the built-in lexer is used by default. */
  readonly highlighter?: CodeHighlighter;
  /** Keep textual markers while omitting token colour utilities. */
  readonly noColor?: boolean;
}

/**
 * Render bounded code with an optional renderer-neutral syntax provider.
 * Source is split into rows before highlighting, so a provider cannot create
 * an unbounded tree or smuggle terminal control sequences through a token.
 */
export const CodeBlock: CatalogueComponent<CodeBlockProps> = (props: CodeBlockProps): UIElement => {
  const {
    children,
    code,
    language,
    label: sourceLabel,
    maxLines,
    truncated = false,
    highlighter,
    noColor = false,
    ...rest
  } = props;
  const normalizedLanguage = boundedLabel(language ?? "");
  const label = boundedLabel(
    sourceLabel ?? (normalizedLanguage.length === 0 ? "code block" : `${normalizedLanguage} code`),
    "code block",
  );
  const source = boundedSource(code);
  const sourceTruncated = truncated || source.length < code.length;
  const limit = boundedLineLimit(maxLines);
  const lineWindow = splitCodeLines(source, limit);
  const lines = lineWindow.lines;
  const linesTruncated = lineWindow.truncated;
  const visible = lines.slice(
    0,
    linesTruncated || sourceTruncated ? Math.max(0, limit - 1) : limit,
  );
  if (visible.length === 0 && !sourceTruncated && !linesTruncated) visible.push("");

  const projection = materializeCodeLines(visible, normalizedLanguage, highlighter, noColor);
  const lineChildren = [...projection.children];
  if (sourceTruncated || linesTruncated || projection.truncated) {
    lineChildren.push(
      NativeText({
        text: CODE_TRUNCATION_MARKER,
        semantics: {
          role: "status",
          name: "code truncation",
          value: CODE_TRUNCATION_MARKER,
          live: "polite",
        },
      }),
    );
  }
  const semanticValue = boundedText(source, 65_536);
  const description =
    normalizedLanguage.length === 0
      ? sourceTruncated || linesTruncated
        ? CODE_TRUNCATION_MARKER
        : undefined
      : normalizedLanguage;
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? lineChildren : [...lineChildren, children],
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: fraction(1),
        overflow: rest.style?.layout?.overflow ?? "scroll",
      }),
      semantics: {
        ...rest.semantics,
        role: "region",
        name: rest.semantics?.name ?? label,
        ...(description === undefined ? {} : { description }),
        value: rest.semantics?.value ?? semanticValue,
      },
    }),
  );
};

/** Default syntax pass intentionally recognizes only bounded lexical forms. */
export const defaultCodeHighlighter: CodeHighlighter = (line, context) => {
  const tokens: CodeToken[] = [];
  const clusters = graphemeClusters(line);
  let clusterIndex = 0;
  let offset = 0;
  while (offset < line.length) {
    const source = line.slice(offset);
    const match = lexicalMatch(source);
    if (match === null) {
      const cluster = clusters[clusterIndex];
      if (cluster === undefined || cluster.start !== offset) {
        throw new RangeError("code highlighter could not preserve a grapheme boundary");
      }
      appendToken(tokens, { kind: "plain", text: cluster.text }, context.maxTokens);
      offset = cluster.end;
      clusterIndex += 1;
      continue;
    }
    appendToken(tokens, match, context.maxTokens);
    offset += match.text.length;
    while (clusters[clusterIndex] !== undefined && (clusters[clusterIndex]?.end ?? 0) <= offset) {
      clusterIndex += 1;
    }
  }
  return Object.freeze(tokens);
};

interface GraphemeCluster {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface LexicalMatch {
  readonly kind: CodeTokenKind;
  readonly text: string;
}

interface CodeLineProjection {
  readonly children: readonly UIElement[];
  readonly truncated: boolean;
}

function materializeCodeLines(
  lines: readonly string[],
  language: string,
  highlighter: CodeHighlighter | undefined,
  noColor: boolean,
): CodeLineProjection {
  const lineChildren: UIElement[] = [];
  let remainingTokens = MAX_CODE_BLOCK_TOKENS;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (line === undefined || remainingTokens === 0) {
      return { children: Object.freeze(lineChildren), truncated: true };
    }
    try {
      const tokens = highlightCodeLine(line, language, highlighter, lineIndex, remainingTokens);
      remainingTokens -= tokens.length;
      lineChildren.push(codeLine(tokens, lineIndex, noColor));
    } catch (cause: unknown) {
      if (!isCodeHighlighterLimitError(cause)) throw cause;
      // A provider can exhaust the aggregate budget before its line is
      // admitted. Keep the source visible, but retain the same per-token bound
      // as the normal admission path instead of leaking one oversized child.
      lineChildren.push(codeLine(plainCodeTokens(line), lineIndex, noColor));
      return { children: Object.freeze(lineChildren), truncated: true };
    }
  }
  return { children: Object.freeze(lineChildren), truncated: false };
}

function highlightCodeLine(
  line: string,
  language: string,
  highlighter: CodeHighlighter | undefined,
  lineIndex: number,
  maxTokens: number,
): readonly CodeToken[] {
  const context = {
    ...(language.length === 0 ? {} : { language }),
    lineIndex,
    maxTokens,
    maxTokenLength: MAX_CODE_TOKEN_LENGTH,
  };
  return highlighter === undefined
    ? defaultCodeHighlighter(line, context)
    : invokeHighlighter(highlighter, line, context);
}

function codeLine(tokens: readonly CodeToken[], lineIndex: number, noColor: boolean): UIElement {
  return NativeView(
    cleanProps({
      children: tokens.map((token) => {
        if (noColor) return NativeText({ text: token.text });
        const className = effectiveTokenClassName(token);
        return NativeText({ text: token.text, className });
      }),
      label: `line ${String(lineIndex + 1)}`,
      style: codeLineStyle(),
    }),
  );
}

function plainCodeTokens(line: string): readonly CodeToken[] {
  try {
    return Object.freeze(
      tokenParts(line, MAX_CODE_TOKEN_LENGTH).map((text) =>
        Object.freeze({ kind: "plain" as const, text }),
      ),
    );
  } catch (cause: unknown) {
    if (!(cause instanceof RangeError) && !(cause instanceof TypeError)) throw cause;
    // A single pathological grapheme can be larger than the token bound. The
    // budget receipt is already visible, so retain a safe prefix rather than
    // allowing fallback admission to rethrow the same limit error.
    return Object.freeze([
      { kind: "plain" as const, text: boundedText(line, MAX_CODE_TOKEN_LENGTH) },
    ]);
  }
}

function invokeHighlighter(
  highlighter: CodeHighlighter,
  line: string,
  context: CodeHighlighterContext,
): readonly CodeToken[] {
  let supplied: readonly CodeToken[];
  try {
    supplied = highlighter(line, context);
  } catch (cause: unknown) {
    if (isCodeHighlighterLimitError(cause)) throw cause;
    throw new Error(`code highlighter failed on line ${String(context.lineIndex + 1)}`, {
      cause,
    });
  }
  return admitTokens(supplied, line, context);
}

function admitTokens(
  supplied: readonly CodeToken[],
  line: string,
  context: CodeHighlighterContext,
): readonly CodeToken[] {
  if (!isReadonlyArray(supplied)) throw new RangeError("code highlighter must return an array");
  if (supplied.length > context.maxTokens) {
    throw new CodeHighlighterLimitError(
      `code highlighter exceeded ${String(context.maxTokens)} tokens`,
    );
  }
  const admitted: CodeToken[] = [];
  let reconstructed = "";
  for (let index = 0; index < supplied.length; index += 1) {
    const candidate: unknown = supplied[index];
    if (!isRecord(candidate) || typeof candidate.text !== "string") {
      throw new RangeError(`code highlighter token ${String(index)} is not text`);
    }
    const kind = tokenKind(candidate.kind);
    const text = candidate.text;
    if (candidate.className !== undefined && typeof candidate.className !== "string") {
      throw new RangeError("code token className must be a string");
    }
    const suppliedToken = supplied[index];
    if (suppliedToken === undefined) throw new RangeError("code highlighter token disappeared");
    const remaining = line.length - reconstructed.length;
    validateTokenText(text.length > remaining ? text.slice(0, Math.max(0, remaining)) : text);
    if (text.length > remaining) {
      throw new RangeError("code highlighter emitted text outside the source line");
    }
    reconstructed += text;
    const parts = tokenParts(text, context.maxTokenLength);
    for (const part of parts) {
      if (admitted.length >= context.maxTokens) {
        throw new CodeHighlighterLimitError(
          `code highlighter exceeded ${String(context.maxTokens)} tokens`,
        );
      }
      admitted.push(
        Object.freeze(
          suppliedToken.className === undefined
            ? { kind, text: part }
            : { kind, text: part, className: suppliedToken.className },
        ),
      );
    }
  }
  if (reconstructed !== line) {
    throw new RangeError("code highlighter must cover each source line exactly once");
  }
  return Object.freeze(admitted);
}

function lexicalMatch(source: string): LexicalMatch | null {
  const comment = /^(?:\/\/|#).*$/u.exec(source);
  if (comment !== null) return { kind: "comment", text: comment[0] };
  const string = /^(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\\r\n])*`)/u.exec(
    source,
  );
  if (string !== null) return { kind: "string", text: string[0] };
  const number = /^(?:0x[\da-f]+|\d+(?:\.\d+)?)/iu.exec(source);
  if (number !== null) return { kind: "number", text: number[0] };
  const word = /^[\p{L}_$][\p{L}\p{N}_$\p{M}]*/u.exec(source);
  if (word !== null) {
    const kind: CodeTokenKind = CODE_KEYWORDS.has(word[0])
      ? "keyword"
      : /^\s*\(/u.test(source.slice(word[0].length))
        ? "function"
        : "plain";
    return { kind, text: word[0] };
  }
  const operator = /^(?:===|!==|=>|==|!=|<=|>=|&&|\|\||[=+*/%<>!&|^-])/u.exec(source);
  if (operator !== null) return { kind: "operator", text: operator[0] };
  const punctuation = /^[{}[\]();,.:]/u.exec(source);
  return punctuation === null ? null : { kind: "punctuation", text: punctuation[0] };
}

const CODE_KEYWORDS = new Set<string>([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "else",
  "export",
  "extends",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "interface",
  "let",
  "new",
  "of",
  "return",
  "switch",
  "throw",
  "try",
  "type",
  "var",
  "while",
]);

const CODE_TOKEN_CLASS_NAMES: Readonly<Record<CodeTokenKind, StyleClassName>> = Object.freeze({
  plain: "fg-text",
  comment: "fg-muted",
  keyword: "fg-accent bold",
  string: "fg-success",
  number: "fg-warning",
  operator: "fg-accent",
  punctuation: "fg-muted",
  function: "fg-text underline",
});

function tokenClassName(kind: CodeTokenKind): StyleClassName {
  return CODE_TOKEN_CLASS_NAMES[kind];
}

function effectiveTokenClassName(token: CodeToken): StyleClassName {
  if (token.className !== undefined) return token.className;
  return tokenClassName(token.kind);
}

function appendToken(tokens: CodeToken[], token: CodeToken, maximum: number): void {
  validateTokenText(token.text);
  for (const part of tokenParts(token.text, MAX_CODE_TOKEN_LENGTH)) {
    const previous = tokens[tokens.length - 1];
    if (previous?.kind === token.kind && previous.className === token.className) {
      const merged = previous.text + part;
      if (merged.length <= MAX_CODE_TOKEN_LENGTH) {
        tokens[tokens.length - 1] = Object.freeze({ ...previous, text: merged });
        continue;
      }
    }
    if (tokens.length >= maximum)
      throw new CodeHighlighterLimitError(`code highlighter exceeded ${String(maximum)} tokens`);
    tokens.push(Object.freeze({ ...token, text: part }));
  }
}

function graphemeClusters(line: string): readonly GraphemeCluster[] {
  const result = segmentUnicode({ text: line });
  if (!result.ok) throw new RangeError("code source could not be segmented into graphemes");
  return result.value.clusters
    .filter((cluster) => cluster.kind !== "hard-break")
    .map((cluster) => ({ start: cluster.sourceStart, end: cluster.sourceEnd, text: cluster.text }));
}

function validateTokenText(text: string): void {
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (
      codePoint === 0x1b ||
      codePoint === 0x0a ||
      codePoint === 0x0d ||
      codePoint === 0x2028 ||
      codePoint === 0x2029
    ) {
      throw new RangeError("code tokens cannot contain ANSI escapes or line breaks");
    }
  }
}

function tokenParts(text: string, maximum: number): readonly string[] {
  if (text.length <= maximum) return [text];
  const clusters = graphemeClusters(text);
  const parts: string[] = [];
  let current = "";
  for (const cluster of clusters) {
    if (cluster.text.length > maximum) {
      throw new CodeHighlighterLimitError(
        `code token grapheme exceeds ${String(maximum)} characters`,
      );
    }
    if (current.length > 0 && current.length + cluster.text.length > maximum) {
      parts.push(current);
      current = "";
    }
    current += cluster.text;
  }
  if (current.length > 0 || text.length === 0) parts.push(current);
  return parts;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isReadonlyArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isCodeHighlighterLimitError(value: unknown): boolean {
  return (
    value instanceof CodeHighlighterLimitError ||
    (isRecord(value) && value.code === CODE_HIGHLIGHTER_LIMIT_CODE)
  );
}

function tokenKind(value: unknown): CodeTokenKind {
  switch (value) {
    case "plain":
    case "comment":
    case "keyword":
    case "string":
    case "number":
    case "operator":
    case "punctuation":
    case "function":
      return value;
    default:
      throw new RangeError("code highlighter emitted an unknown token kind");
  }
}

function boundedSource(value: string): string {
  return boundedText(value, MAX_CODE_BLOCK_SOURCE_LENGTH);
}

interface CodeLineWindow {
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

/**
 * Read only the rows the surface can admit. `String#split` would allocate one
 * entry for every newline before the line budget could discard the tail.
 */
function splitCodeLines(source: string, limit: number): CodeLineWindow {
  const lines: string[] = [];
  let start = 0;
  while (lines.length < limit) {
    const newline = source.indexOf("\n", start);
    if (newline < 0) {
      lines.push(source.slice(start));
      return { lines: Object.freeze(lines), truncated: false };
    }
    lines.push(source.slice(start, newline));
    start = newline + 1;
  }
  return { lines: Object.freeze(lines), truncated: true };
}

function boundedText(value: string, maximum: number): string {
  let sanitized = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    const replacement = isUnsafeCodePoint(codePoint) ? " " : character;
    if (sanitized.length + replacement.length > maximum) break;
    sanitized += replacement;
    if (sanitized.length === maximum) break;
  }
  return sanitized;
}

function isUnsafeCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0 && codePoint <= 0x08) ||
    codePoint === 0x0b ||
    codePoint === 0x0c ||
    (codePoint >= 0x0d && codePoint <= 0x1f) ||
    codePoint === 0x7f ||
    codePoint === 0x1b ||
    codePoint === 0x2028 ||
    codePoint === 0x2029
  );
}

function boundedLabel(value: string, fallback = "code block"): string {
  const bounded = boundedText(value.trim(), 4_096);
  return bounded.length === 0 ? fallback : bounded;
}

function boundedLineLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return MAX_CODE_BLOCK_LINES;
  return Math.max(1, Math.min(MAX_CODE_BLOCK_LINES, Math.floor(value)));
}

function codeLineStyle() {
  return {
    layout: { width: fraction(1), height: cells(1), overflow: "scroll" as const },
  };
}
