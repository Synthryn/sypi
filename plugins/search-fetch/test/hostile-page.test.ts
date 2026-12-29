import { expect, test } from "vitest";
import { htmlToMarkdown } from "../src/markdown.ts";

/** Half the response cap: a parser that searches again from every tag needs minutes for these. */
const SIZE = 128 * 1024;
const fill = (part: string, size = SIZE) => part.repeat(Math.floor(size / part.length));

test.each([
  ["unfinished tags", fill("<a ")],
  ["unfinished quoted attributes", fill('<a x="')],
  ["unfinished comments", fill("<!--")],
  ["deep nesting", fill("<b>")],
  ["stray end tags in deep nesting", fill("<b>", SIZE / 2) + fill("</i>", SIZE / 2)],
  ["nested tables", fill("<table><tr><td>")],
  ["nested quotes", fill("<blockquote>quoted text ")],
  ["implied ends in deep nesting", `<p><div>${fill("<b>", SIZE / 2)}${fill("<h1>", SIZE / 2)}`],
])("a page of %s converts in time and keeps the text before it", (_name, hostile) => {
  const started = performance.now();
  const { markdown } = htmlToMarkdown(`<p>Readable start.</p>${hostile}`);
  expect(markdown).toContain("Readable start.");
  // test-lint-allow no-wall-clock-assertion: the time bound is the contract: a hostile page must not stall the turn
  expect(performance.now() - started).toBeLessThan(3000);
});

test("a table inside a cell renders its rows once", () => {
  const { markdown } = htmlToMarkdown(
    "<table><tr><td>outer<table><tr><td>inner</td></tr></table></td></tr></table>",
  );
  expect(markdown.match(/inner/gu)).toHaveLength(1);
});
