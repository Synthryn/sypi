import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import {
  CODE_TRUNCATION_MARKER,
  CodeBlock,
  MAX_CODE_BLOCK_SOURCE_LENGTH,
  MAX_CODE_BLOCK_TOKENS,
  MAX_CODE_BLOCK_LINES,
  MAX_CODE_TOKEN_LENGTH,
  type CodeHighlighter,
} from "../src/code-block.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;

function invalidHighlighter(
  tokens: readonly { readonly kind: "plain"; readonly text: string }[],
): CodeHighlighter {
  return () => tokens;
}

function textOf(element: UIElement): string {
  const own = element.props.text;
  return (typeof own === "string" ? own : "") + element.children.map(textOf).join("");
}

function hasBoundedText(element: UIElement): boolean {
  const text = element.props.text;
  return typeof text === "string" && text.length <= MAX_CODE_TOKEN_LENGTH;
}

function renderAt(element: UIElement, columns: number): RenderedElement {
  const result = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows: 8 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function expectBoundedPlacement(
  placement: RenderedElement["result"]["layout"]["placements"][number],
  columns: number,
): void {
  const clipped = placement.clippedRect;
  if (clipped === null) return;
  expect(clipped.x).toBeGreaterThanOrEqual(0);
  expect(clipped.x + clipped.width).toBeLessThanOrEqual(columns);
  expect(clipped.y).toBeGreaterThanOrEqual(0);
  expect(clipped.y + clipped.height).toBeLessThanOrEqual(8);
}

const overflowHighlighter: CodeHighlighter = (line) =>
  Array.from({ length: MAX_CODE_BLOCK_TOKENS + 1 }, () => ({
    kind: "plain" as const,
    text: line,
  }));
const echoHighlighter: CodeHighlighter = (line) => [{ kind: "plain", text: line }];
const oversizedHighlighter: CodeHighlighter = () => [
  { kind: "plain", text: "x".repeat(MAX_CODE_BLOCK_SOURCE_LENGTH * 2) },
];
const budgetReceiptHighlighter: CodeHighlighter = () => {
  const error = new Error("highlighter token budget exhausted");
  Object.defineProperty(error, "code", { value: "sytui-code-highlighter-limit" });
  throw error;
};

describe("SyTUI CodeBlock surface", () => {
  it("uses bounded built-in lexical tokens without ANSI interpretation", () => {
    const surface = CodeBlock({
      language: "ts",
      code: "const answer = 42; // ready\nconst emoji = '👩‍💻';\n\u001b[31mnot-red",
    });

    expect(textOf(surface)).toContain("const answer = 42; // ready");
    expect(textOf(surface)).toContain(" [31mnot-red");
    expect(surface.props.semantics).toMatchObject({
      role: "region",
      name: "ts code",
      description: "ts",
    });
    const firstLine = surface.children[0];
    expect(firstLine?.children.some((child) => child.props.className === "fg-accent bold")).toBe(
      true,
    );
    expect(
      surface.children[1]?.children.some((child) => child.props.className === "fg-success"),
    ).toBe(true);
  });

  it("admits a line provider with exact coverage and bounded context", () => {
    const calls: Array<{
      readonly line: string;
      readonly lineIndex: number;
      readonly language?: string;
    }> = [];
    const highlighter: CodeHighlighter = (line, context) => {
      calls.push({ line, lineIndex: context.lineIndex, language: context.language });
      return [
        { kind: "keyword", text: line.slice(0, 3) },
        { kind: "plain", text: line.slice(3) },
      ];
    };
    const surface = CodeBlock({ code: "let value", language: "ts", highlighter });

    expect(calls).toEqual([{ line: "let value", lineIndex: 0, language: "ts" }]);
    expect(textOf(surface)).toContain("let value");
    expect(surface.children[0]?.children[0]?.props.className).toBe("fg-accent bold");
  });

  it("rejects providers that emit multiline, partial, or unbounded tokens", () => {
    expect(() =>
      CodeBlock({
        code: "abc",
        highlighter: invalidHighlighter([{ kind: "plain", text: "ab" }]),
      }),
    ).toThrow(/cover each source line exactly once/u);
    expect(() =>
      CodeBlock({
        code: "abc",
        highlighter: invalidHighlighter([{ kind: "plain", text: "a\nbc" }]),
      }),
    ).toThrow(/ANSI escapes or line breaks/u);
  });

  it("rejects oversized provider output before retaining text outside the source", () => {
    expect(() => CodeBlock({ code: "x", highlighter: oversizedHighlighter })).toThrow(
      /outside the source line/u,
    );
  });

  it("keeps source rows, syntax children, and accessibility frames bounded at 20 columns", () => {
    const source = Array.from(
      { length: MAX_CODE_BLOCK_LINES + 4 },
      (_, index) => `const row${String(index)} = 1;`,
    ).join("\n");
    for (const columns of VIEWPORTS) {
      const surface = CodeBlock({ code: source, maxLines: 6 });
      const rendered = renderAt(surface, columns);
      expect(rendered.cellFrame).toMatchObject({ columns, rows: 8 });
      expect(rendered.cellFrame.cells).toHaveLength(columns * 8);
      expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
      for (const placement of rendered.result.layout.placements) {
        expectBoundedPlacement(placement, columns);
      }
    }
  });

  it("does not split newline-heavy input before the row budget", () => {
    const surface = CodeBlock({
      code: "\n".repeat(MAX_CODE_BLOCK_LINES + 8),
      maxLines: 4,
    });

    expect(surface.children).toHaveLength(4);
    expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
  });

  it("truncates built-in highlighting on aggregate token budget", () => {
    const source = Array.from(
      { length: MAX_CODE_BLOCK_LINES },
      (_, index) => `const value${String(index)} = 1;`,
    ).join("\n");
    expect(source.length).toBeLessThanOrEqual(MAX_CODE_BLOCK_SOURCE_LENGTH);
    const surface = CodeBlock({
      code: source,
      maxLines: MAX_CODE_BLOCK_LINES,
    });

    expect(surface.children.length).toBeLessThan(MAX_CODE_BLOCK_LINES + 1);
    expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
    expect(surface.props.semantics).toMatchObject({ role: "region" });
  });

  it("truncates instead of throwing when a provider exhausts its token budget", () => {
    const source = "const value = 1";
    const surface = CodeBlock({ code: source, highlighter: overflowHighlighter });

    expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
    expect(textOf(surface)).toContain(source);
  });

  it("keeps an over-budget fallback split into bounded plain tokens", () => {
    const source = "x".repeat(MAX_CODE_TOKEN_LENGTH * 2 + 1);
    const surface = CodeBlock({
      code: source,
      highlighter: overflowHighlighter,
    });
    const line = surface.children[0];

    expect(line?.children.every(hasBoundedText)).toBe(true);
    expect(textOf(surface)).toContain(source);
    expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
  });

  it("keeps a pathological grapheme fallback fail-soft", () => {
    const source = `a${"\u0301".repeat(MAX_CODE_TOKEN_LENGTH * 2)}`;
    expect(() => CodeBlock({ code: source })).not.toThrow();

    const surface = CodeBlock({ code: source });
    expect(textOf(surface)).toContain(CODE_TRUNCATION_MARKER);
    expect(surface.children[0]?.children.every(hasBoundedText)).toBe(true);
  });

  it("recognizes a provider's bounded-budget receipt without leaking an error", () => {
    expect(() =>
      CodeBlock({ code: "const value = 1", highlighter: budgetReceiptHighlighter }),
    ).not.toThrow();
    expect(
      textOf(CodeBlock({ code: "const value = 1", highlighter: budgetReceiptHighlighter })),
    ).toContain(CODE_TRUNCATION_MARKER);
  });

  it("splits oversized provider tokens without splitting source text", () => {
    const code = "x".repeat(MAX_CODE_TOKEN_LENGTH + 1);
    const surface = CodeBlock({ code, highlighter: echoHighlighter });

    expect(textOf(surface)).toContain(code);
    expect(surface.children[0]?.children.length).toBeGreaterThan(1);
    expect(textOf(surface)).not.toContain(CODE_TRUNCATION_MARKER);
  });

  it("keeps a long default-lexer token bounded instead of throwing", () => {
    const code = `const ${"x".repeat(MAX_CODE_TOKEN_LENGTH + 1)}`;
    const surface = CodeBlock({ code });

    expect(textOf(surface)).toContain(code);
    expect(textOf(surface)).not.toContain(CODE_TRUNCATION_MARKER);
  });

  it("can preserve the no-colour text path", () => {
    const surface = CodeBlock({ code: "const value = 1", noColor: true });
    expect(
      surface.children[0]?.children.every((child) => child.props.className === undefined),
    ).toBe(true);
  });
});
