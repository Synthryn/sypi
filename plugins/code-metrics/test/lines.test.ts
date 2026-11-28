import { describe, expect, it } from "vitest";
import { languageOf } from "../src/languages.ts";
import { countLines } from "../src/lines.ts";

const count = (path: string, text: string) => {
  const language = languageOf(path);
  if (language === undefined) throw new Error(`no language for ${path}`);
  return countLines(text, language);
};

describe("lines of code", () => {
  it("separates code, comments and blanks, with a comment after code still code", () => {
    expect(
      count(
        "a.ts",
        `// header
import x from "y"; // trailing

/* block
   still block */
const a = "// not a comment"; /* inline */
`,
      ),
    ).toEqual({ code: 2, comment: 3, blank: 1 });
  });

  it("counts a docstring at the start of a line as comment and an assigned string as code", () => {
    expect(
      count(
        "a.py",
        `"""Module doc
more doc"""
x = 1  # c
s = """text
more"""
`,
      ),
    ).toEqual({ code: 3, comment: 2, blank: 0 });
  });

  it("knows each language's comment markers", () => {
    expect(count("a.sql", "-- c\nselect 1;\n")).toEqual({ code: 1, comment: 1, blank: 0 });
    expect(count("a.sh", "#!/bin/sh\necho '#'\n")).toEqual({ code: 1, comment: 1, blank: 0 });
    expect(count("a.html", "<!-- x\ny -->\n<p>a</p>\n")).toEqual({ code: 1, comment: 2, blank: 0 });
    expect(count("a.rs", 'let r: &\'a str = "//";\n/// doc\n')).toEqual({
      code: 1,
      comment: 1,
      blank: 0,
    });
  });
});
