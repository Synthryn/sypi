import { Marked, type Token, Tokenizer, type Tokens } from "marked";
import { getCapabilities, hyperlink, isImageLine } from "../terminal-image.ts";
import type { Component } from "../tui.ts";
import { applyBackgroundToLine, visibleWidth, wrapTextWithAnsi } from "../utils.ts";
import { Text } from "./text.ts";
import { virtualizedLinesFromArray, type VirtualizedLines } from "../virtualized-lines.ts";

const STRICT_STRIKETHROUGH_REGEX = /^(~~)(?=[^\s~])((?:\\.|[^\\])*?(?:\\.|[^\s~\\]))\1(?=[^~]|$)/;
const DIAGRAM_LANGUAGES = new Set(["dot", "graphviz", "mermaid", "plantuml"]);
const MAX_DIAGRAM_FALLBACK_LINES = 12;
const DIAGRAM_EDGE_REGEX =
  /<-->|-->>|->>|-\.->|<\|--|<\|\.\.|\.\.>|==>|-->|---|->|\*--|o--|--o|--\*|--\)|-\)|--x|-x/gu;

// ESC-led pattern built from the ESC code point so no control char appears
// literally in a regex (no-control-regex).
const ESC = "\x1b";
const RESET_SGR_REGEX = new RegExp(`${ESC}\\[0m`, "g");
const TERMINAL_ESCAPE_REGEX = new RegExp(
  `${ESC}(?:\\[[0-?]*[ -/]*[@-~]|\\][^\\x07${ESC}]*(?:\\x07|${ESC}\\\\))`,
  "gu",
);

function terminalSafeDiagramText(value: string): string {
  return Array.from(value.replace(TERMINAL_ESCAPE_REGEX, ""))
    .filter((character) => {
      const codePoint = character.codePointAt(0);
      return codePoint !== undefined && codePoint >= 0x20 && codePoint !== 0x7f;
    })
    .join("")
    .replace(/<br\s*\/?>/giu, " ")
    .replace(/<[^>]+>/gu, "")
    .replace(/^(["'])|(["'])$/gu, "")
    .trim();
}

function diagramLabel(value: string): string {
  const trimmed = value.trim().replace(/;$/u, "");
  const nodeId = /^[A-Za-z0-9_.-]+/u.exec(trimmed)?.[0] ?? "";
  const withoutNodeId = ["[", "(", "{"].includes(trimmed[nodeId.length] ?? "")
    ? trimmed.slice(nodeId.length)
    : trimmed;
  return terminalSafeDiagramText(
    withoutNodeId
      .replaceAll("[", "")
      .replaceAll("]", "")
      .replaceAll("{", "")
      .replaceAll("}", "")
      .replaceAll("(", "")
      .replaceAll(")", "")
      .trim(),
  );
}

function diagramLanguage(info: string | undefined): string | undefined {
  const language = info?.trim().split(/\s+/u)[0]?.toLowerCase();
  return language && DIAGRAM_LANGUAGES.has(language) ? language : undefined;
}

function diagramNodeLabels(source: string): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  const definitions = source.matchAll(
    /(?:^|[\s;])([A-Za-z][A-Za-z0-9_.-]*)\s*(\[[^\]]+\]|\{[^}]+\}|\([^)]+\))/gmu,
  );
  for (const definition of definitions) {
    const id = definition[1];
    const label = diagramLabel(definition[2]);
    if (id && label) labels.set(id, label);
  }
  return labels;
}

function resolveDiagramLabel(value: string, labels: ReadonlyMap<string, string>): string {
  const id = /^[A-Za-z][A-Za-z0-9_.-]*/u.exec(value.trim())?.[0];
  return (id ? labels.get(id) : undefined) ?? diagramLabel(value);
}

function diagramFallbackLines(source: string): string[] {
  const lines: string[] = [];
  let omitted = 0;
  const nodeLabels = diagramNodeLabels(source);
  for (const sourceLine of source.split(/[;\n]/u)) {
    const line = sourceLine.trim().replace(/--\s+(.+?)\s+-->/gu, "-->|$1|");
    if (
      !line ||
      /^(?:%%|graph|digraph|flowchart|sequenceDiagram|stateDiagram|classDiagram|@start|@end|participant|actor|subgraph|end\b|direction\b|classDef\b|class\b|style\b|linkStyle\b)/iu.test(
        line,
      )
    )
      continue;
    const edges = [...line.matchAll(DIAGRAM_EDGE_REGEX)];
    if (edges.length === 0) continue;
    const endpoints = [line.slice(0, edges[0]?.index)];
    const annotations: string[] = [];
    for (let index = 0; index < edges.length; index++) {
      const edge = edges[index];
      const nextEdge = edges[index + 1];
      const start = (edge.index ?? 0) + edge[0].length;
      const end = nextEdge?.index ?? line.length;
      let endpoint = line.slice(start, end).trim();
      let annotation = "";
      const pipeLabel = /^\|([^|]+)\|/u.exec(endpoint);
      if (pipeLabel) {
        annotation = terminalSafeDiagramText(pipeLabel[1]);
        endpoint = endpoint.slice(pipeLabel[0].length).trim();
      } else if (edges.length === 1 && /^(?:--?>>|--?>)/u.test(edge[0])) {
        const messageSeparator = endpoint.indexOf(":");
        if (messageSeparator >= 0) {
          annotation = terminalSafeDiagramText(endpoint.slice(messageSeparator + 1));
          endpoint = endpoint.slice(0, messageSeparator).trim();
        }
      }
      endpoints.push(endpoint);
      annotations.push(annotation);
    }
    for (let index = 0; index < edges.length; index++) {
      const left = resolveDiagramLabel(endpoints[index] ?? "", nodeLabels);
      const right = resolveDiagramLabel(endpoints[index + 1] ?? "", nodeLabels);
      if (!left || !right) continue;
      const annotation = annotations[index];
      const operator = edges[index]?.[0] ?? "";
      const arrow = operator.startsWith("<") ? "<-" : "->";
      const isMessage = operator.includes(">>") || /[)x]$/u.test(operator);
      const connection = annotation
        ? isMessage
          ? `${left} ${arrow} ${right}: ${annotation}`
          : `${left} -- ${annotation} ${arrow} ${right}`
        : `${left} ${arrow} ${right}`;
      if (lines.length < MAX_DIAGRAM_FALLBACK_LINES) lines.push(connection);
      else omitted++;
    }
  }
  if (omitted > 0) lines.push(`... ${omitted} more connections`);
  return lines.length > 0 ? lines : ["diagram source omitted"];
}

class StrictStrikethroughTokenizer extends Tokenizer {
  override del(src: string): Tokens.Del | undefined {
    const match = STRICT_STRIKETHROUGH_REGEX.exec(src);
    if (!match) {
      return undefined;
    }

    const text = match[2];
    return {
      type: "del",
      raw: match[0],
      text,
      tokens: this.lexer.inlineTokens(text),
    };
  }
}

function trimPartialClosingFences(tokens: readonly Token[]): void {
  const token = tokens[tokens.length - 1];
  if (token?.type === "list") {
    trimPartialClosingFences(token.items[token.items.length - 1]?.tokens ?? []);
    return;
  }
  if (token?.type === "blockquote") {
    trimPartialClosingFences(token.tokens ?? []);
    return;
  }
  if (token?.type !== "code") {
    return;
  }

  // Trim streamed partial closing fences so code blocks do not shrink/flicker
  // when the final fence character arrives.
  const marker = /^(`{3,}|~{3,})/.exec(token.raw)?.[1];
  const lastLine = token.raw.split("\n").pop();
  const partial = /^( {0,3})(`+|~+)$/.exec(lastLine ?? "");
  const partialMarker = partial?.[2] ?? "";
  if (
    !marker ||
    partialMarker.length >= marker.length ||
    partialMarker[0] !== marker[0] ||
    partial === null
  ) {
    return;
  }

  token.text = token.text.slice(0, -partial[0].length).replace(/\n$/, "");
}

function isPlainParagraph(tokens: readonly Token[]): boolean {
  if (tokens.length !== 1) return false;
  const token = tokens[0];
  return (
    token?.type === "paragraph" &&
    (token.tokens ?? []).every((child) => child.type === "text" && child.escaped !== true)
  );
}

function isDefinitelyPlainText(text: string): boolean {
  if (/[`*_~<>[\\\]]/u.test(text) || /\n\n| {2,}\n/u.test(text)) return false;
  return !/(?:^|\n) {0,3}(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s)/u.test(text);
}

const markdownParser = new Marked();
markdownParser.setOptions({
  tokenizer: new StrictStrikethroughTokenizer(),
});

/**
 * Default text styling for markdown content.
 * Applied to all text unless overridden by markdown formatting.
 */
export interface DefaultTextStyle {
  /** Foreground color function */
  color?: (text: string) => string;
  /** Background color function */
  bgColor?: (text: string) => string;
  /** Bold text */
  bold?: boolean;
  /** Italic text */
  italic?: boolean;
  /** Strikethrough text */
  strikethrough?: boolean;
  /** Underline text */
  underline?: boolean;
}

/**
 * Theme functions for markdown elements.
 * Each function takes text and returns styled text with ANSI codes.
 */
export interface MarkdownTheme {
  heading: (text: string) => string;
  link: (text: string) => string;
  linkUrl: (text: string) => string;
  code: (text: string) => string;
  codeBlock: (text: string) => string;
  codeBlockBorder: (text: string) => string;
  quote: (text: string) => string;
  quoteBorder: (text: string) => string;
  hr: (text: string) => string;
  listBullet: (text: string) => string;
  bold: (text: string) => string;
  italic: (text: string) => string;
  strikethrough: (text: string) => string;
  underline: (text: string) => string;
  highlightCode?: (code: string, lang?: string) => string[];
  /** Prefix applied to each rendered code block line (default: "  ") */
  codeBlockIndent?: string;
}

export interface MarkdownOptions {
  /** Preserve source list markers instead of normalizing them. */
  preserveOrderedListMarkers?: boolean;
  /** Preserve source backslash escapes instead of normalizing escaped punctuation. */
  preserveBackslashEscapes?: boolean;
}

interface InlineStyleContext {
  applyText: (text: string) => string;
  stylePrefix: string;
}

export class Markdown implements Component {
  private text: string;
  private paddingX: number; // Left/right padding
  private paddingY: number; // Top/bottom padding
  private defaultTextStyle?: DefaultTextStyle;
  private theme: MarkdownTheme;
  private options: MarkdownOptions;
  private defaultStylePrefix?: string;

  // Cache for rendered output
  private cachedText?: string;
  private cachedWidth?: number;
  private cachedLines?: string[];
  private plainTextCheck?: { readonly text: string; readonly plain: boolean };
  private parsedTokens?: { readonly text: string; readonly tokens: Token[] };
  private plainTextComponent?: { readonly text: string; readonly component: Text };

  constructor(
    text: string,
    paddingX: number,
    paddingY: number,
    theme: MarkdownTheme,
    defaultTextStyle?: DefaultTextStyle,
    options?: MarkdownOptions,
  ) {
    this.text = text;
    this.paddingX = paddingX;
    this.paddingY = paddingY;
    this.theme = theme;
    this.defaultTextStyle = defaultTextStyle;
    this.options = options ? { ...options } : {};
  }

  setText(text: string): void {
    this.text = text;
    this.invalidate();
  }

  invalidate(): void {
    this.cachedText = undefined;
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
    this.plainTextCheck = undefined;
    this.parsedTokens = undefined;
    this.plainTextComponent = undefined;
  }

  getContentLines(width: number): VirtualizedLines {
    if (!this.text || this.text.trim() === "") return virtualizedLinesFromArray(this.render(width));

    const normalizedText = this.text.replace(/\t/gu, "   ");
    const cached = this.plainTextCheck;
    const plain =
      cached?.text === normalizedText
        ? cached.plain
        : isDefinitelyPlainText(normalizedText) ||
          isPlainParagraph(this.getParsedTokens(normalizedText));
    this.plainTextCheck = { text: normalizedText, plain };
    if (!plain) return virtualizedLinesFromArray(this.render(width));

    const cachedText = this.plainTextComponent;
    const text =
      cachedText?.text === normalizedText
        ? cachedText.component
        : new Text(normalizedText, this.paddingX, this.paddingY, undefined, (value) =>
            this.applyDefaultStyle(value),
          );
    this.plainTextComponent = { text: normalizedText, component: text };
    return text.getContentLines(width);
  }

  render(width: number): string[] {
    // Check cache
    if (this.cachedLines && this.cachedText === this.text && this.cachedWidth === width) {
      return this.cachedLines;
    }

    // Calculate available width for content (subtract horizontal padding)
    const contentWidth = Math.max(1, width - this.paddingX * 2);

    // Don't render anything if there's no actual text
    if (!this.text || this.text.trim() === "") {
      const result: string[] = [];
      // Update cache
      this.cachedText = this.text;
      this.cachedWidth = width;
      this.cachedLines = result;
      return result;
    }

    // Replace tabs with 3 spaces for consistent rendering
    const normalizedText = this.text.replace(/\t/g, "   ");

    // Parse markdown to HTML-like tokens
    const tokens = this.getParsedTokens(normalizedText);

    // Convert tokens to styled terminal output
    const renderedLines: string[] = [];

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const nextToken = tokens[i + 1];
      const tokenLines = this.renderToken(token, contentWidth, nextToken?.type);
      for (const tokenLine of tokenLines) {
        renderedLines.push(tokenLine);
      }
    }

    // Wrap lines (NO padding, NO background yet)
    const wrappedLines: string[] = [];
    for (const line of renderedLines) {
      if (isImageLine(line)) {
        wrappedLines.push(line);
      } else {
        for (const wrappedLine of wrapTextWithAnsi(line, contentWidth)) {
          wrappedLines.push(wrappedLine);
        }
      }
    }

    // Add margins and background to each wrapped line
    const leftMargin = " ".repeat(this.paddingX);
    const rightMargin = " ".repeat(this.paddingX);
    const bgFn = this.defaultTextStyle?.bgColor;
    const contentLines: string[] = [];

    for (const line of wrappedLines) {
      if (isImageLine(line)) {
        contentLines.push(line);
        continue;
      }

      const lineWithMargins = leftMargin + line + rightMargin;

      if (bgFn) {
        contentLines.push(applyBackgroundToLine(lineWithMargins, width, bgFn));
      } else {
        // No background - just pad to width
        const visibleLen = visibleWidth(lineWithMargins);
        const paddingNeeded = Math.max(0, width - visibleLen);
        contentLines.push(lineWithMargins + " ".repeat(paddingNeeded));
      }
    }

    // Add top/bottom padding (empty lines)
    const emptyLine = " ".repeat(width);
    const emptyLines: string[] = [];
    for (let i = 0; i < this.paddingY; i++) {
      const line = bgFn ? applyBackgroundToLine(emptyLine, width, bgFn) : emptyLine;
      emptyLines.push(line);
    }

    // Combine top padding, content, and bottom padding
    const result = emptyLines.concat(contentLines, emptyLines);

    // Update cache
    this.cachedText = this.text;
    this.cachedWidth = width;
    this.cachedLines = result;

    return result.length > 0 ? result : [""];
  }

  private getParsedTokens(normalizedText: string): Token[] {
    const cached = this.parsedTokens;
    if (cached?.text === normalizedText) return cached.tokens;
    const tokens = markdownParser.lexer(normalizedText);
    trimPartialClosingFences(tokens);
    this.parsedTokens = { text: normalizedText, tokens };
    return tokens;
  }

  /**
   * Apply default text style to a string.
   * This is the base styling applied to all text content.
   * NOTE: Background color is NOT applied here - it's applied at the padding stage
   * to ensure it extends to the full line width.
   */
  private applyDefaultStyle(text: string): string {
    if (!this.defaultTextStyle) {
      return text;
    }

    let styled = text;

    // Apply foreground color (NOT background - that's applied at padding stage)
    if (this.defaultTextStyle.color) {
      styled = this.defaultTextStyle.color(styled);
    }

    // Apply text decorations using this.theme
    if (this.defaultTextStyle.bold) {
      styled = this.theme.bold(styled);
    }
    if (this.defaultTextStyle.italic) {
      styled = this.theme.italic(styled);
    }
    if (this.defaultTextStyle.strikethrough) {
      styled = this.theme.strikethrough(styled);
    }
    if (this.defaultTextStyle.underline) {
      styled = this.theme.underline(styled);
    }

    return styled;
  }

  private getDefaultStylePrefix(): string {
    if (!this.defaultTextStyle) {
      return "";
    }

    if (this.defaultStylePrefix !== undefined) {
      return this.defaultStylePrefix;
    }

    this.defaultStylePrefix = this.getStylePrefix((text) => this.applyDefaultStyle(text));
    return this.defaultStylePrefix;
  }

  private getStylePrefix(styleFn: (text: string) => string): string {
    const sentinel = "\u0000";
    const styled = styleFn(sentinel);
    const sentinelIndex = styled.indexOf(sentinel);
    return sentinelIndex >= 0 ? styled.slice(0, sentinelIndex) : "";
  }

  private getDefaultInlineStyleContext(): InlineStyleContext {
    return {
      applyText: (text: string) => this.applyDefaultStyle(text),
      stylePrefix: this.getDefaultStylePrefix(),
    };
  }

  private renderToken(
    token: Token,
    width: number,
    nextTokenType?: string,
    styleContext?: InlineStyleContext,
  ): string[] {
    const lines: string[] = [];

    switch (token.type) {
      case "heading": {
        const headingLevel = token.depth;
        const headingPrefix = `${"#".repeat(headingLevel)} `;

        // Build a heading-specific style context so inline tokens (codespan, bold, etc.)
        // restore heading styling after their own ANSI resets instead of falling back to
        // the default text style.
        let headingStyleFn: (text: string) => string;
        if (headingLevel === 1) {
          headingStyleFn = (text: string) =>
            this.theme.heading(this.theme.bold(this.theme.underline(text)));
        } else {
          headingStyleFn = (text: string) => this.theme.heading(this.theme.bold(text));
        }

        const headingStyleContext: InlineStyleContext = {
          applyText: headingStyleFn,
          stylePrefix: this.getStylePrefix(headingStyleFn),
        };

        const headingText = this.renderInlineTokens(token.tokens || [], headingStyleContext);
        const styledHeading =
          headingLevel >= 3 ? headingStyleFn(headingPrefix) + headingText : headingText;
        lines.push(styledHeading);
        if (nextTokenType && nextTokenType !== "space") {
          lines.push(""); // Add spacing after headings (unless space token follows)
        }
        break;
      }

      case "paragraph": {
        const paragraphText = this.renderInlineTokens(token.tokens || [], styleContext);
        lines.push(paragraphText);
        // Don't add spacing if next token is space or list
        if (nextTokenType && nextTokenType !== "list" && nextTokenType !== "space") {
          lines.push("");
        }
        break;
      }

      case "text":
        lines.push(this.renderInlineTokens([token], styleContext));
        break;

      case "code": {
        const indent = this.theme.codeBlockIndent ?? "  ";
        const language = diagramLanguage(token.lang);
        if (language) {
          lines.push(this.theme.codeBlockBorder(`[${language} diagram]`));
          for (const diagramLine of diagramFallbackLines(token.text)) {
            lines.push(`${indent}${this.theme.codeBlock(diagramLine)}`);
          }
          if (nextTokenType && nextTokenType !== "space") lines.push("");
          break;
        }
        lines.push(this.theme.codeBlockBorder(`\`\`\`${token.lang || ""}`));
        if (this.theme.highlightCode) {
          const highlightedLines = this.theme.highlightCode(token.text, token.lang);
          for (const hlLine of highlightedLines) {
            lines.push(`${indent}${hlLine}`);
          }
        } else {
          // Split code by newlines and style each line
          const codeLines = token.text.split("\n");
          for (const codeLine of codeLines) {
            lines.push(`${indent}${this.theme.codeBlock(codeLine)}`);
          }
        }
        lines.push(this.theme.codeBlockBorder("```"));
        if (nextTokenType && nextTokenType !== "space") {
          lines.push(""); // Add spacing after code blocks (unless space token follows)
        }
        break;
      }

      case "list": {
        const listLines = this.renderList(token as Tokens.List, 0, width, styleContext);
        lines.push(...listLines);
        // Don't add spacing after lists if a space token follows
        // (the space token will handle it)
        break;
      }

      case "table": {
        const tableLines = this.renderTable(
          token as Tokens.Table,
          width,
          nextTokenType,
          styleContext,
        );
        lines.push(...tableLines);
        break;
      }

      case "blockquote": {
        const quoteStyle = (text: string) => this.theme.quote(this.theme.italic(text));
        const quoteStylePrefix = this.getStylePrefix(quoteStyle);
        const applyQuoteStyle = (line: string): string => {
          if (!quoteStylePrefix) {
            return quoteStyle(line);
          }
          const lineWithReappliedStyle = line.replace(
            RESET_SGR_REGEX,
            `\x1b[0m${quoteStylePrefix}`,
          );
          return quoteStyle(lineWithReappliedStyle);
        };

        // Calculate available width for quote content (subtract border "│ " = 2 chars)
        const quoteContentWidth = Math.max(1, width - 2);

        // Blockquotes contain block-level tokens (paragraph, list, code, etc.), so render
        // children with renderToken() instead of renderInlineTokens().
        // Default message style should not apply inside blockquotes.
        const quoteInlineStyleContext: InlineStyleContext = {
          applyText: (text: string) => text,
          stylePrefix: quoteStylePrefix,
        };
        const quoteTokens = token.tokens || [];
        const renderedQuoteLines: string[] = [];
        for (let i = 0; i < quoteTokens.length; i++) {
          const quoteToken = quoteTokens[i];
          const nextQuoteToken = quoteTokens[i + 1];
          renderedQuoteLines.push(
            ...this.renderToken(
              quoteToken,
              quoteContentWidth,
              nextQuoteToken?.type,
              quoteInlineStyleContext,
            ),
          );
        }

        // Avoid rendering an extra empty quote line before the outer blockquote spacing.
        while (
          renderedQuoteLines.length > 0 &&
          renderedQuoteLines[renderedQuoteLines.length - 1] === ""
        ) {
          renderedQuoteLines.pop();
        }

        for (const quoteLine of renderedQuoteLines) {
          const styledLine = applyQuoteStyle(quoteLine);
          const wrappedLines = wrapTextWithAnsi(styledLine, quoteContentWidth);
          for (const wrappedLine of wrappedLines) {
            lines.push(this.theme.quoteBorder("│ ") + wrappedLine);
          }
        }
        if (nextTokenType && nextTokenType !== "space") {
          lines.push(""); // Add spacing after blockquotes (unless space token follows)
        }
        break;
      }

      case "hr":
        lines.push(this.theme.hr("─".repeat(Math.min(width, 80))));
        if (nextTokenType && nextTokenType !== "space") {
          lines.push(""); // Add spacing after horizontal rules (unless space token follows)
        }
        break;

      case "html":
        // Render HTML as plain text (escaped for terminal)
        if ("raw" in token && typeof token.raw === "string") {
          lines.push(this.applyDefaultStyle(token.raw.trim()));
        }
        break;

      case "space":
        // Space tokens represent blank lines in markdown
        lines.push("");
        break;

      default:
        // Handle any other token types as plain text
        if ("text" in token && typeof token.text === "string") {
          lines.push(token.text);
        }
    }

    return lines;
  }

  private renderInlineTokens(tokens: Token[], styleContext?: InlineStyleContext): string {
    let result = "";
    const resolvedStyleContext = styleContext ?? this.getDefaultInlineStyleContext();
    const { applyText, stylePrefix } = resolvedStyleContext;
    const applyTextWithNewlines = (text: string): string => {
      const segments: string[] = text.split("\n");
      return segments.map((segment: string) => applyText(segment)).join("\n");
    };

    for (const token of tokens) {
      switch (token.type) {
        case "escape":
          result += applyTextWithNewlines(
            this.options.preserveBackslashEscapes ? token.raw : token.text,
          );
          break;

        case "text":
          // Text tokens in list items can have nested tokens for inline formatting
          if (token.tokens && token.tokens.length > 0) {
            result += this.renderInlineTokens(token.tokens, resolvedStyleContext);
          } else {
            result += applyTextWithNewlines(token.text);
          }
          break;

        case "paragraph":
          // Paragraph tokens contain nested inline tokens
          result += this.renderInlineTokens(token.tokens || [], resolvedStyleContext);
          break;

        case "strong": {
          const boldContent = this.renderInlineTokens(token.tokens || [], resolvedStyleContext);
          result += this.theme.bold(boldContent) + stylePrefix;
          break;
        }

        case "em": {
          const italicContent = this.renderInlineTokens(token.tokens || [], resolvedStyleContext);
          result += this.theme.italic(italicContent) + stylePrefix;
          break;
        }

        case "codespan":
          result += this.theme.code(token.text) + stylePrefix;
          break;

        case "link": {
          const linkText = this.renderInlineTokens(token.tokens || [], resolvedStyleContext);
          const styledLink = this.theme.link(this.theme.underline(linkText));
          if (getCapabilities().hyperlinks) {
            // OSC 8: render as a clickable hyperlink. The URL is not printed inline,
            // so we always show only the link text regardless of whether it matches href.
            result += hyperlink(styledLink, token.href) + stylePrefix;
          } else {
            // Fallback: print URL in parentheses when text differs from href.
            // Compare raw token.text (not styled) against href for the equality check.
            // For mailto: links strip the prefix (autolinked emails use text="foo@bar.com"
            // but href="mailto:foo@bar.com").
            const hrefForComparison = token.href.startsWith("mailto:")
              ? token.href.slice(7)
              : token.href;
            if (token.text === token.href || token.text === hrefForComparison) {
              result += styledLink + stylePrefix;
            } else {
              result += styledLink + this.theme.linkUrl(` (${token.href})`) + stylePrefix;
            }
          }
          break;
        }

        case "br":
          result += "\n";
          break;

        case "del": {
          const delContent = this.renderInlineTokens(token.tokens || [], resolvedStyleContext);
          result += this.theme.strikethrough(delContent) + stylePrefix;
          break;
        }

        case "html":
          // Render inline HTML as plain text
          if ("raw" in token && typeof token.raw === "string") {
            result += applyTextWithNewlines(token.raw);
          }
          break;

        default:
          // Handle any other inline token types as plain text
          if ("text" in token && typeof token.text === "string") {
            result += applyTextWithNewlines(token.text);
          }
      }
    }

    // Strip any style prefixes that ended up appended at the very end.
    while (true) {
      if (!stylePrefix || !result.endsWith(stylePrefix)) break;
      result = result.slice(0, -stylePrefix.length);
    }

    return result;
  }

  private getOrderedListMarker(item: Tokens.ListItem): string | undefined {
    const match = /^(?: {0,3})(\d{1,9}[.)])[ \t]+/.exec(item.raw);
    return match ? `${match[1]} ` : undefined;
  }

  private getUnorderedListMarker(item: Tokens.ListItem): string | undefined {
    const match = /^(?: {0,3})([-+*])(?:[ \t]+|(?=\r?\n|$))/.exec(item.raw);
    return match ? `${match[1]} ` : undefined;
  }

  /**
   * Render a list with proper nesting support
   */
  private renderList(
    token: Tokens.List,
    depth: number,
    width: number,
    styleContext?: InlineStyleContext,
  ): string[] {
    const lines: string[] = [];
    const indent = "    ".repeat(depth);
    // Use the list's start property (defaults to 1 for ordered lists)
    const startNumber = typeof token.start === "number" ? token.start : 1;

    for (let i = 0; i < token.items.length; i++) {
      const item = token.items[i];
      const isLastItem = i === token.items.length - 1;
      const bullet = token.ordered
        ? this.options.preserveOrderedListMarkers
          ? (this.getOrderedListMarker(item) ?? `${startNumber + i}. `)
          : `${startNumber + i}. `
        : this.options.preserveOrderedListMarkers
          ? (this.getUnorderedListMarker(item) ?? "- ")
          : "- ";
      const taskMarker = item.task ? `[${item.checked ? "x" : " "}] ` : "";
      const marker = bullet + taskMarker;
      const firstPrefix = indent + this.theme.listBullet(marker);
      const continuationPrefix = indent + " ".repeat(visibleWidth(marker));
      const itemWidth = Math.max(1, width - visibleWidth(firstPrefix));
      let renderedAnyLine = false;

      for (const itemToken of item.tokens) {
        if (itemToken.type === "list") {
          lines.push(...this.renderList(itemToken as Tokens.List, depth + 1, width, styleContext));
          renderedAnyLine = true;
          continue;
        }

        const itemLines = this.renderToken(itemToken, itemWidth, undefined, styleContext);
        for (const line of itemLines) {
          for (const wrappedLine of wrapTextWithAnsi(line, itemWidth)) {
            const linePrefix = renderedAnyLine ? continuationPrefix : firstPrefix;
            lines.push(linePrefix + wrappedLine);
            renderedAnyLine = true;
          }
        }
      }

      if (!renderedAnyLine) {
        lines.push(firstPrefix);
      }

      if (token.loose && !isLastItem) {
        lines.push("");
      }
    }

    return lines;
  }

  /**
   * Get the visible width of the longest word in a string.
   */
  private getLongestWordWidth(text: string, maxWidth?: number): number {
    const words = text.split(/\s+/).filter((word) => word.length > 0);
    let longest = 0;
    for (const word of words) {
      longest = Math.max(longest, visibleWidth(word));
    }
    if (maxWidth === undefined) {
      return longest;
    }
    return Math.min(longest, maxWidth);
  }

  /**
   * Wrap a table cell to fit into a column.
   *
   * Delegates to wrapTextWithAnsi() so ANSI codes + long tokens are handled
   * consistently with the rest of the renderer.
   */
  private wrapCellText(text: string, maxWidth: number): string[] {
    return wrapTextWithAnsi(text, Math.max(1, maxWidth));
  }

  /**
   * Render a table with width-aware cell wrapping.
   * Cells that don't fit are wrapped to multiple lines.
   */
  private renderTable(
    token: Tokens.Table,
    availableWidth: number,
    nextTokenType?: string,
    styleContext?: InlineStyleContext,
  ): string[] {
    const lines: string[] = [];
    const numCols = token.header.length;
    const border = (text: string): string => this.theme.codeBlockBorder(text);

    if (numCols === 0) {
      return lines;
    }

    // Calculate border overhead: "│ " + (n-1) * " │ " + " │"
    // = 2 + (n-1) * 3 + 2 = 3n + 1
    const borderOverhead = 3 * numCols + 1;
    const availableForCells = availableWidth - borderOverhead;
    if (availableForCells < numCols) {
      // Too narrow to render a stable table. Fall back to raw markdown.
      const fallbackLines = token.raw ? wrapTextWithAnsi(token.raw, availableWidth) : [];
      if (nextTokenType && nextTokenType !== "space") {
        fallbackLines.push("");
      }
      return fallbackLines;
    }

    const maxUnbrokenWordWidth = 30;

    // Calculate natural column widths (what each column needs without constraints)
    const naturalWidths: number[] = [];
    const minWordWidths: number[] = [];
    for (let i = 0; i < numCols; i++) {
      const headerText = this.renderInlineTokens(token.header[i].tokens || [], styleContext);
      naturalWidths[i] = visibleWidth(headerText);
      minWordWidths[i] = Math.max(1, this.getLongestWordWidth(headerText, maxUnbrokenWordWidth));
    }
    for (const row of token.rows) {
      for (let i = 0; i < row.length; i++) {
        const cellText = this.renderInlineTokens(row[i].tokens || [], styleContext);
        naturalWidths[i] = Math.max(naturalWidths[i] || 0, visibleWidth(cellText));
        minWordWidths[i] = Math.max(
          minWordWidths[i] || 1,
          this.getLongestWordWidth(cellText, maxUnbrokenWordWidth),
        );
      }
    }

    let minColumnWidths = minWordWidths;
    let minCellsWidth = minColumnWidths.reduce((a, b) => a + b, 0);

    if (minCellsWidth > availableForCells) {
      minColumnWidths = Array.from({ length: numCols }, () => 1);
      const remaining = availableForCells - numCols;

      if (remaining > 0) {
        const totalWeight = minWordWidths.reduce(
          (total, width) => total + Math.max(0, width - 1),
          0,
        );
        const growth = minWordWidths.map((width) => {
          const weight = Math.max(0, width - 1);
          return totalWeight > 0 ? Math.floor((weight / totalWeight) * remaining) : 0;
        });

        for (let i = 0; i < numCols; i++) {
          minColumnWidths[i] += growth[i] ?? 0;
        }

        const allocated = growth.reduce((total, width) => total + width, 0);
        let leftover = remaining - allocated;
        for (let i = 0; leftover > 0 && i < numCols; i++) {
          minColumnWidths[i]++;
          leftover--;
        }
      }

      minCellsWidth = minColumnWidths.reduce((a, b) => a + b, 0);
    }

    // Calculate column widths that fit within available width
    const totalNaturalWidth = naturalWidths.reduce((a, b) => a + b, 0) + borderOverhead;
    let columnWidths: number[];

    if (totalNaturalWidth <= availableWidth) {
      // Everything fits naturally
      columnWidths = naturalWidths.map((width, index) => Math.max(width, minColumnWidths[index]));
    } else {
      // Need to shrink columns to fit
      const totalGrowPotential = naturalWidths.reduce((total, width, index) => {
        return total + Math.max(0, width - minColumnWidths[index]);
      }, 0);
      const extraWidth = Math.max(0, availableForCells - minCellsWidth);
      columnWidths = minColumnWidths.map((minWidth, index) => {
        const naturalWidth = naturalWidths[index];
        const minWidthDelta = Math.max(0, naturalWidth - minWidth);
        let grow = 0;
        if (totalGrowPotential > 0) {
          grow = Math.floor((minWidthDelta / totalGrowPotential) * extraWidth);
        }
        return minWidth + grow;
      });

      // Adjust for rounding errors - distribute remaining space
      const allocated = columnWidths.reduce((a, b) => a + b, 0);
      let remaining = availableForCells - allocated;
      while (remaining > 0) {
        let grew = false;
        for (let i = 0; i < numCols && remaining > 0; i++) {
          if (columnWidths[i] < naturalWidths[i]) {
            columnWidths[i]++;
            remaining--;
            grew = true;
          }
        }
        if (!grew) {
          break;
        }
      }
    }

    const borderCells = columnWidths.map((w) => "─".repeat(w));
    lines.push(border(`┌─${borderCells.join("─┬─")}─┐`));

    // Render header with wrapping
    const headerCellLines: string[][] = token.header.map((cell, i) => {
      const text = this.renderInlineTokens(cell.tokens || [], styleContext);
      return this.wrapCellText(text, columnWidths[i]);
    });
    const headerLineCount = Math.max(...headerCellLines.map((c) => c.length));

    for (let lineIdx = 0; lineIdx < headerLineCount; lineIdx++) {
      const rowParts = headerCellLines.map((cellLines, colIdx) => {
        const text = cellLines[lineIdx] || "";
        const padded = text + " ".repeat(Math.max(0, columnWidths[colIdx] - visibleWidth(text)));
        return this.theme.bold(padded);
      });
      lines.push(border("│ ") + rowParts.join(border(" │ ")) + border(" │"));
    }

    const separatorLine = border(`├─${borderCells.join("─┼─")}─┤`);
    lines.push(separatorLine);

    // Render rows with wrapping
    for (let rowIndex = 0; rowIndex < token.rows.length; rowIndex++) {
      const row = token.rows[rowIndex];
      const rowCellLines: string[][] = row.map((cell, i) => {
        const text = this.renderInlineTokens(cell.tokens || [], styleContext);
        return this.wrapCellText(text, columnWidths[i]);
      });
      const rowLineCount = Math.max(...rowCellLines.map((c) => c.length));

      for (let lineIdx = 0; lineIdx < rowLineCount; lineIdx++) {
        const rowParts = rowCellLines.map((cellLines, colIdx) => {
          const text = cellLines[lineIdx] || "";
          return text + " ".repeat(Math.max(0, columnWidths[colIdx] - visibleWidth(text)));
        });
        lines.push(border("│ ") + rowParts.join(border(" │ ")) + border(" │"));
      }

      if (rowIndex < token.rows.length - 1) {
        lines.push(separatorLine);
      }
    }

    lines.push(border(`└─${borderCells.join("─┴─")}─┘`));

    if (nextTokenType && nextTokenType !== "space") {
      lines.push(""); // Add spacing after table
    }
    return lines;
  }
}
