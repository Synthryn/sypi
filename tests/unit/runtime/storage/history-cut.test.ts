import { expect, it } from "vitest";
import { historyCut } from "../../../../packages/runtime/src/storage/journal/history-cut.ts";

/** The parts a message is read in, oldest first. */
function parts(text: string): string[] {
  const bytes = Buffer.from(text);
  const found: string[] = [];
  for (let end = bytes.length; end > 0;) {
    const start = historyCut(bytes, end);
    expect(start).toBeLessThan(end);
    found.unshift(bytes.subarray(start, end).toString());
    end = start;
  }
  expect(found.join("")).toBe(text);
  return found;
}
const fences = (part: string) => part.split("\n").filter((line) => /^\s*(?:```|~~~)/u.test(line));
const prose = (lines: number) => "a line of words to fill the page\n".repeat(lines);

it("never starts a part inside a code block that fits one", () => {
  const block = `\`\`\`ts\n${"const value = 1;\n".repeat(500)}\`\`\`\n`;
  const found = parts(`${prose(150)}\n${block}\n${prose(150)}\n${block}`);
  expect(found.length).toBeGreaterThan(2);
  for (const part of found) expect(fences(part).length % 2).toBe(0);
});

it("starts parts at a paragraph, else a line, else between two characters", () => {
  const paragraphs = parts(`${prose(20)}\n`.repeat(20));
  const later = paragraphs.slice(1);
  const earlier = paragraphs.slice(0, -1);
  expect(later.length).toBeGreaterThan(0);
  expect(earlier.length).toBeGreaterThan(0);
  for (const part of later) expect(part.startsWith("a line of words")).toBe(true);
  for (const part of earlier) expect(part.endsWith("\n\n")).toBe(true);
  const lines = parts(prose(600)).slice(1);
  expect(lines.length).toBeGreaterThan(0);
  for (const part of lines) expect(part.startsWith("a line")).toBe(true);
  const wide = parts("😀".repeat(3000));
  expect(wide.length).toBeGreaterThan(1);
  for (const part of wide) expect(part).not.toContain("\ufffd");
});

it("reads a tilde line, inline backticks and a shorter mark as part of the block they are in", () => {
  const inner = `~~~\n\`\`\`\n${"text\n".repeat(1200)}`;
  const found = parts(`${prose(200)}\n\`\`\`\`md\n${inner}\`\`\`\`\n`);
  expect(found.at(-1)).toContain(inner);
  expect(found.at(-1)?.startsWith("````md")).toBe(true);
  const inline = parts(`\`\`\`not a fence\`\`\`\n\n${`${prose(20)}\n`.repeat(20)}`);
  expect(inline.length).toBeGreaterThan(2);
});

it("cuts a block too long for one part, and one that never closes", () => {
  for (const close of ["```\n", ""]) {
    const found = parts(`\`\`\`\n${"0123456789\n".repeat(20_000)}${close}`);
    expect(found.length).toBeGreaterThan(1);
    for (const part of found) expect(Buffer.byteLength(part)).toBeLessThanOrEqual(32_768);
  }
});
