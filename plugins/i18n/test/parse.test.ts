import { describe, expect, it } from "vitest";
import { insertKeys } from "../src/insert.ts";
import { parseLocale, type Format } from "../src/parse.ts";
import { patchOf } from "../src/patch.ts";
import { mismatch, placeholders } from "../src/placeholders.ts";

const entries = (format: Format, text: string) =>
  Object.fromEntries(
    parseLocale(format, text, () => false).entries.map((entry) => [entry.key, entry.value]),
  );

describe("locale file formats", () => {
  it("flattens nested JSON, lists and non-text values", () => {
    expect(
      entries("json", `{"a":{"b":"x","c":[ "one", "two" ]},"n":3,"z":null,"flat.key":"y"}`),
    ).toEqual({
      "a.b": "x",
      "a.c[0]": "one",
      "a.c[1]": "two",
      n: "3",
      z: "",
      "flat.key": "y",
    });
  });

  it("reports broken JSON instead of throwing", () => {
    const parsed = parseLocale("json", "{ nope", () => false);
    expect(parsed.entries).toEqual([]);
    expect(parsed.problems[0]).toMatch(/invalid JSON/u);
  });

  it("reads the YAML subset: maps, quotes, block scalars, lists, comments", () => {
    const text = `# comment
app:
  title: Plain value # trailing
  quoted: "Say \\"hi\\""
  single: 'it''s'
  empty:
  folded: >
    one
    two
  literal: |
    a
    b
menu:
- First
- Second
`;
    expect(entries("yaml", text)).toEqual({
      "app.title": "Plain value",
      "app.quoted": 'Say "hi"',
      "app.single": "it's",
      "app.empty": "",
      "app.folded": "one two",
      "app.literal": "a\nb",
      "menu[0]": "First",
      "menu[1]": "Second",
    });
  });

  it("strips a YAML file's locale root only when the caller says it is a locale", () => {
    const text = "en:\n  a: 1\n  b: 2\n";
    expect(parseLocale("yaml", text, (name) => name === "en").entries.map((e) => e.key)).toEqual([
      "a",
      "b",
    ]);
    expect(parseLocale("yaml", text, () => false).entries.map((e) => e.key)).toEqual([
      "en.a",
      "en.b",
    ]);
  });

  it("says what YAML it cannot read", () => {
    const parsed = parseLocale("yaml", "a:\n  - k: v\n  - k: w\nb: ok\n", () => false);
    expect(parsed.problems.join()).toMatch(/lists of maps/u);
    expect(parsed.entries.map((e) => e.key)).toContain("b");
  });

  it("reads gettext: context, plurals, fuzzy, multi-line, header", () => {
    const text = `msgid ""
msgstr ""
"Plural-Forms: nplurals=3; plural=x;\\n"

#, fuzzy
msgid "Open"
msgstr "Ouvrir"

msgctxt "menu"
msgid "File"
msgstr "Fi"
"chier"

msgid "A file"
msgid_plural "%d files"
msgstr[0] "Un"
msgstr[1] ""

#~ msgid "Gone"
#~ msgstr "Parti"
`;
    const parsed = parseLocale("po", text, () => false);
    expect(parsed.plurals).toBe(3);
    expect(parsed.entries).toEqual([
      { key: "Open", value: "Ouvrir", origin: "Open", fuzzy: true },
      { key: "menu\u0004File", value: "Fichier", origin: "File" },
      { key: "A file", value: "", origin: "A file", plural: "%d files" },
    ]);
  });

  it("reads .properties: separators, comments, continuations, escapes", () => {
    const text = "# c\n! c\na=1\nb: 2\nc 3\nlong = x \\\n   y\nu=\\u00e9\\n\nk\\ ey=v\n";
    expect(entries("properties", text)).toEqual({
      a: "1",
      b: "2",
      c: "3",
      long: "x y",
      u: "é\n",
      "k ey": "v",
    });
  });
});

describe("placeholders", () => {
  it.each([
    ["Hello {name}, {count, plural, one {# item} other {# items}}", ["{count}", "{name}"]],
    [
      "Hi {{user.name}} %s %1$s %(who)s %{rails} 100%% 50% off %d",
      ["%(who)s", "%1$s", "%d", "%s", "%{rails}", "{{user.name}}"],
    ],
    ["Plain text, {} and { }", []],
  ])("%s", (text, expected) => expect(placeholders(text)).toEqual(expected));

  it("tells what is missing and what is unexpected", () => {
    expect(mismatch(["{a}", "%s", "%s"], ["{a}", "%s", "{b}"])).toEqual({
      missing: ["%s"],
      unexpected: ["{b}"],
    });
  });
});

const target = (format: Format, text: string, extra = {}) => ({
  format,
  text,
  root: undefined,
  locale: "fr",
  plurals: undefined,
  nested: true,
  ...extra,
});
const reread = (format: Format, text: string) => parseLocale(format, text, (name) => name === "fr");

describe("adding keys to a file", () => {
  it("nests JSON keys into the existing objects and keeps its indentation", () => {
    const before = `{\n    "a": { "b": "x" },\n    "z": "last"\n}\n`;
    const { text } = insertKeys(target("json", before), [
      { key: "a.c", value: "new" },
      { key: "d.e.f", value: "deep" },
    ]);
    expect(JSON.parse(text)).toEqual({
      a: { b: "x", c: "new" },
      z: "last",
      d: { e: { f: "deep" } },
    });
    expect(text).toContain('\n    "a": {');
    expect(text.endsWith("}\n")).toBe(true);
  });

  it("adds flat keys to a flat JSON file", () => {
    const { text } = insertKeys(target("json", `{"a.b":"x"}`), [{ key: "a.c", value: "y" }]);
    expect(JSON.parse(text)).toEqual({ "a.b": "x", "a.c": "y" });
  });

  it("does not overwrite what is in the way", () => {
    const { text, skipped } = insertKeys(target("json", `{"a":"x"}`, { nested: false }), [
      { key: "a", value: "y" },
    ]);
    expect(JSON.parse(text)).toEqual({ a: "x" });
    expect(skipped[0]?.key).toBe("a");
  });

  it("puts YAML keys at the end of their parent block, with the file's indentation", () => {
    const before = `fr:\n    app:\n        title: T\n    other: o\n`;
    const { text } = insertKeys(target("yaml", before, { root: "fr" }), [
      { key: "app.more", value: 'say "x"' },
      { key: "brand.new.key", value: "v" },
    ]);
    expect(text).toBe(
      `fr:\n    app:\n        title: T\n        more: "say \\"x\\""\n    other: o\n    brand:\n        new:\n            key: "v"\n`,
    );
    expect(reread("yaml", text).entries.map((e) => e.key)).toEqual([
      "app.title",
      "app.more",
      "other",
      "brand.new.key",
    ]);
  });

  it("starts a YAML file with its locale root", () => {
    const { text } = insertKeys(target("yaml", "", { root: "fr" }), [{ key: "a.b", value: "c" }]);
    expect(text).toBe(`fr:\n  a:\n    b: "c"\n`);
  });

  it("appends gettext entries with context, plural forms and a header for a new file", () => {
    const { text } = insertKeys(target("po", "", { plurals: 3 }), [
      { key: "menu\u0004File", value: "File" },
      { key: "One", value: "", plural: "Many" },
    ]);
    const parsed = parseLocale("po", text, () => false);
    expect(text).toContain('"Language: fr\\n"');
    expect(text).toContain('msgstr[2] ""');
    expect(parsed.entries.map((e) => e.key)).toEqual(["menu\u0004File", "One"]);
  });

  it("appends properties with escapes", () => {
    const { text } = insertKeys(target("properties", "a=1"), [{ key: "k ey", value: "x\ny" }]);
    expect(text).toBe("a=1\nk\\ ey=x\\ny\n");
    expect(entries("properties", text)).toEqual({ a: "1", "k ey": "x\ny" });
  });
});

describe("filling in empty translations", () => {
  it("replaces an empty value in place in every format, and leaves a real one alone", () => {
    const json = insertKeys(target("json", `{"a":"","b":{"c":""},"d":"kept"}`), [
      { key: "a", value: "A" },
      { key: "b.c", value: "C" },
      { key: "d", value: "D" },
    ]);
    expect(JSON.parse(json.text)).toEqual({ a: "A", b: { c: "C" }, d: "kept" });
    expect(json.skipped.map((item) => item.key)).toEqual(["d"]);
    const yaml = insertKeys(target("yaml", `fr:\n  a:\n    b:\n  c: kept\n`, { root: "fr" }), [
      { key: "a.b", value: "B" },
      { key: "c", value: "C" },
    ]);
    expect(yaml.text).toBe(`fr:\n  a:\n    b: "B"\n  c: kept\n`);
    expect(yaml.skipped.map((item) => item.key)).toEqual(["c"]);
    const props = insertKeys(target("properties", "a=\nb=1\nk\\ ey =\n"), [
      { key: "a", value: "A" },
      { key: "b", value: "B" },
      { key: "k ey", value: "K" },
    ]);
    expect(props.text).toBe("a=A\nb=1\nk\\ ey=K\n");
    expect(props.skipped.map((item) => item.key)).toEqual(["b"]);
  });

  it("fills a gettext entry's msgstr and drops its fuzzy mark instead of duplicating the msgid", () => {
    const before = `msgid ""\nmsgstr ""\n\n#, fuzzy, c-format\nmsgid "Hi %s"\nmsgstr "Salut"\n\nmsgid "Bye"\nmsgstr ""\n\nmsgid "Kept"\nmsgstr "Gardé"\n`;
    const { text, skipped } = insertKeys(target("po", before), [
      { key: "Hi %s", value: "Hello %s" },
      { key: "Bye", value: "Bye" },
      { key: "Kept", value: "x" },
      { key: "New", value: "New" },
    ]);
    expect(text.match(/msgid "Bye"/gu)).toHaveLength(1);
    expect(text).toContain('#, c-format\nmsgid "Hi %s"\nmsgstr "Hello %s"');
    expect(text).not.toContain("fuzzy");
    expect(text).toContain('msgid "Kept"\nmsgstr "Gardé"');
    expect(
      parseLocale("po", text, () => false).entries.map((e) => [e.key, e.value, e.fuzzy ?? false]),
    ).toEqual([
      ["Hi %s", "Hello %s", false],
      ["Bye", "Bye", false],
      ["Kept", "Gardé", false],
      ["New", "New", false],
    ]);
    expect(skipped.map((item) => item.key)).toEqual(["Kept"]);
  });
});

describe("the smallest write", () => {
  it("widens the changed part until it occurs once, and applies back to the new text", () => {
    const before = `{\n  "a": "x",\n  "b": "x",\n  "c": "x"\n}\n`;
    const after = `{\n  "a": "x",\n  "b": "x",\n  "bb": "y",\n  "c": "x"\n}\n`;
    const patch = patchOf(before, after);
    expect(patch?.oldText).toBeDefined();
    expect(before.indexOf(patch?.oldText ?? "")).toBe(before.lastIndexOf(patch?.oldText ?? ""));
    expect(before.replace(patch?.oldText ?? "", () => patch?.newText ?? "")).toBe(after);
    expect((patch?.oldText ?? "").length).toBeLessThan(before.length);
  });

  it("is a whole new file when there was none, and nothing when nothing changed", () => {
    expect(patchOf("", "abc")).toEqual({ oldText: undefined, newText: "abc" });
    expect(patchOf("same", "same")).toBeUndefined();
  });
});
