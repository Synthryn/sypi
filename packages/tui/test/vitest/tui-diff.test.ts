import { describe, expect, it } from "vitest";
import type { Fg } from "../../../coding-agent/src/core/card.ts";
import {
  diffBody,
  langFromPath,
  parseDiffLine,
  SPLIT_MIN_WIDTH,
  tokenize,
} from "../../../coding-agent/src/core/tui/diff.ts";
import { visibleWidth } from "../../../coding-agent/src/core/tui/width.ts";

/** Marker style: «token:text» so assertions see exactly what was painted. */
const fg: Fg = (color, text) => `«${color}:${text}»`;
/** Identity colouring — geometry is what the width assertions care about. */
const plain: Fg = (_color, text) => text;

describe("core/tui/diff parseDiffLine", () => {
  it("splits sign, line-number field, and code (indent preserved)", () => {
    const p = parseDiffLine("+ 12     const x = 1;");
    expect(p.kind).toBe("add");
    expect(p.num).toBe(" 12");
    expect(p.code).toBe("    const x = 1;");
  });
  it("classifies removals and context", () => {
    expect(parseDiffLine("-  3 old").kind).toBe("del");
    expect(parseDiffLine("   3 same").kind).toBe("ctx");
  });
});

describe("core/tui/diff tokenize / langFromPath", () => {
  it("maps extensions to a spec, unknown → undefined", () => {
    expect(langFromPath("src/a.tsx")).toBeDefined();
    expect(langFromPath("main.py")).toBeDefined();
    expect(langFromPath("notes.txt")).toBeUndefined();
    expect(langFromPath("Makefile")).toBeUndefined();
  });
  it("splits keyword / string / comment / plain spans", () => {
    const spec = langFromPath("a.ts");
    expect(spec).toBeDefined();
    if (spec === undefined) return;
    const spans = tokenize('const x = "hi"; // note', spec);
    const byKind = (k: string): string[] => spans.filter((s) => s.kind === k).map((s) => s.text);
    expect(byKind("keyword")).toContain("const");
    expect(byKind("string")).toContain('"hi"');
    expect(byKind("comment")).toContain("// note");
    // reassembling the spans reproduces the input exactly (full coverage)
    expect(spans.map((s) => s.text).join("")).toBe('const x = "hi"; // note');
  });
  it("respects string escapes and python # comments", () => {
    const py = langFromPath("x.py");
    expect(py).toBeDefined();
    if (py === undefined) return;
    const spans = tokenize('s = "a\\"b" # done', py);
    expect(spans.some((s) => s.kind === "string" && s.text === '"a\\"b"')).toBe(true);
    expect(spans.some((s) => s.kind === "comment" && s.text === "# done")).toBe(true);
  });
});

describe("core/tui/diff diffBody — split vs unified", () => {
  const diff = '+ 1 const a = "x";\n-  2 let b = 1;\n   3 keep';

  it("unified below the threshold: red/green + highlighted tokens, no split gutter", () => {
    const lines = diffBody(diff, "a.ts", SPLIT_MIN_WIDTH - 1, fg);
    expect(lines).toHaveLength(3);
    const body = lines.join("\n");
    expect(body).toContain("«toolDiffAdded:+»");
    expect(body).toContain("«toolDiffRemoved:-»");
    expect(body).toContain("«syntaxKeyword:const»");
    expect(body).toContain('«syntaxString:"x"»');
    expect(body).not.toContain(" │ ");
  });

  it("side-by-side at/above the threshold: two columns split by a gutter", () => {
    const lines = diffBody(diff, "a.ts", 120, fg);
    const body = lines.join("\n");
    expect(body).toContain("«dim: │ »");
    const paired = lines.find((l) => l.includes("«toolDiffRemoved:-»"));
    expect(paired).toBeDefined();
    expect(paired ?? "").toContain("«toolDiffAdded:+»");
  });

  it("split rows never exceed the inner width (columns fit the card)", () => {
    const width = 120;
    const inner = width - 4;
    const colW = Math.floor((inner - 3) / 2);
    const lines = diffBody(diff, "a.ts", width, plain);
    for (const line of lines) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(inner);
      expect(visibleWidth(line)).toBe(2 * colW + 3);
    }
  });

  it("unknown extension → no highlighting, still red/green", () => {
    const body = diffBody("+ 1 const a = 1;", "notes.txt", 80, fg).join("\n");
    expect(body).toContain("«toolDiffAdded:+»");
    expect(body).not.toContain("«syntaxKeyword:");
  });
});
