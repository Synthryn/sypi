import { expect, it } from "vitest";
import { lineDiff } from "../src/diff.ts";
import { kindOf, prettyJson, prettyMarkup, size, span } from "../src/format.ts";

it("re-indents JSON and keeps numbers and escapes exactly as sent", () => {
  const source =
    '{"id":12345678901234567890,"name":"a \\"q\\" , : {","tags":[],"nested":{"ok":true,"list":[1,2.50]},"e":{}}';
  const out = prettyJson(source) as string;
  expect(out).toContain('"id": 12345678901234567890');
  expect(out).toContain('"name": "a \\"q\\" , : {"');
  expect(out).toContain('"tags": []');
  expect(out).toContain('"e": {}');
  expect(out).toContain('    "ok": true');
  expect(JSON.parse(out)).toEqual(JSON.parse(source));
});

it("leaves text that is not complete JSON alone", () => {
  expect(prettyJson('{"a":')).toBeUndefined();
  expect(kindOf("text/plain", '{"a":')).toBe("text");
  expect(kindOf("", '{"a":1}')).toBe("json");
  expect(kindOf("application/problem+json", "x")).toBe("json");
  expect(kindOf("image/png", "x")).toBe("binary");
  expect(kindOf("text/html", "")).toBe("empty");
});

it("indents markup by depth, joins short elements and keeps script contents as written", () => {
  const out = prettyMarkup(
    '<!doctype html><html><head><title>Hi</title><meta charset="utf-8"><script>if (a < b) {\n  go();\n}</script></head><body><p>one <b>two</b></p><br/></body></html>',
  );
  expect(out.split("\n")).toEqual([
    "<!doctype html>",
    "<html>",
    "  <head>",
    "    <title>Hi</title>",
    '    <meta charset="utf-8">',
    "    <script>",
    "      if (a < b) {",
    "        go();",
    "      }",
    "    </script>",
    "  </head>",
    "  <body>",
    "    <p>",
    "      one",
    "      <b>two</b>",
    "    </p>",
    "    <br/>",
    "  </body>",
    "</html>",
  ]);
});

it("reads sizes and times the way people say them", () => {
  expect([size(900), size(2048), size(3 * 1024 * 1024)]).toEqual(["900 B", "2.0 KB", "3.0 MB"]);
  expect([span(42.4), span(1500)]).toEqual(["42 ms", "1.5 s"]);
});

it("diffs lines with context around each change and nothing for equal texts", () => {
  const before = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].join("\n");
  const after = ["a", "b", "c", "d", "E", "f", "g", "h", "i", "j", "k"].join("\n");
  const diff = lineDiff(before, after, ["one", "two"]);
  expect(diff.added).toBe(2);
  expect(diff.removed).toBe(1);
  expect(diff.patch.split("\n")).toEqual([
    "--- one",
    "+++ two",
    "@@ -2,9 +2,10 @@",
    " b",
    " c",
    " d",
    "-e",
    "+E",
    " f",
    " g",
    " h",
    " i",
    " j",
    "+k",
  ]);
  expect(lineDiff(before, before, ["a", "b"]).patch).toBe("");
  // Changes further apart than the context give separate hunks.
  const far = lineDiff(
    Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n"),
    Array.from({ length: 20 }, (_, i) => (i === 1 || i === 18 ? `x${i}` : `l${i}`)).join("\n"),
    ["a", "b"],
  );
  expect(far.patch.split("\n").filter((line) => line.startsWith("@@"))).toEqual([
    "@@ -1,5 +1,5 @@",
    "@@ -16,5 +16,5 @@",
  ]);
});

it("compares only the first lines of very long texts and says so", () => {
  const long = Array.from({ length: 500 }, (_, at) => `line ${at}`).join("\n");
  const diff = lineDiff(long, `${long}\nmore`, ["a", "b"], 3, 50);
  expect(diff.cut).toBe(true);
  expect(diff.patch).toBe("");
});
