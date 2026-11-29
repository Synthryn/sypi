import { expect, it } from "vitest";
import { configuration, RULES, type Rule } from "../src/config.ts";
import { check, loadResources } from "../src/check.ts";
import { applyEdits, kindOf, mask, sentences } from "../src/lint.ts";

const none = { glossary: new Map<string, string>(), dictionary: new Set<string>(), notes: [] };
const run = (text: string, rules: Rule[], label = "doc.md", resources = none, extra = {}) =>
  check(text, label, configuration({ rules, ...extra }), resources);
const kinds = (text: string, rule: Rule, extra = {}) =>
  run(text, [rule], "doc.md", none, extra).findings.map((f) => f.excerpt);

it("passive: finds be-verb plus participle, regular and irregular, not adjectives or needs", () => {
  expect(kinds("The file was written by the tool. It is also made quickly.", "passive")).toEqual([
    "was written",
    "is also made",
  ]);
  expect(kinds("We need it indeed. He is happy. The code is clean.", "passive")).toEqual([]);
  expect(kinds("Errors are reported.", "passive")).toEqual(["are reported"]);
});

it("weasel: reports vague words and phrases with a removal that keeps the spacing", () => {
  const [f] = run("This is very fast and kind of slow.", ["weasel"]).findings;
  expect(f).toMatchObject({ rule: "weasel", severity: "warning", line: 1, column: 9 });
  expect(kinds("This is very fast and kind of slow.", "weasel")).toEqual(["very", "kind of"]);
  const all = run("This is very fast and kind of slow.", ["weasel"]).findings.flatMap((x) =>
    x.edit ? [x.edit] : [],
  );
  expect(applyEdits("This is very fast and kind of slow.", all).text).toBe(
    "This is fast and slow.",
  );
  // at a sentence start there is no safe removal
  expect(run("Really good.", ["weasel"]).findings[0]?.edit).toBeUndefined();
  expect(kinds("It is blazing fast.", "weasel", { extraWeaselWords: ["blazing"] })).toEqual([
    "blazing",
  ]);
  expect(kinds("Every word is plain.", "weasel")).toEqual([]);
});

it("wordy: suggests the short form and keeps a capital", () => {
  const found = run("In order to win, utilize it.", ["wordy"]).findings;
  expect(found.map((f) => [f.excerpt, f.edit?.text])).toEqual([
    ["In order to", "To"],
    ["utilize", "use"],
  ]);
  expect(
    applyEdits(
      "In order to win, utilize it.",
      found.flatMap((f) => (f.edit ? [f.edit] : [])),
    ).text,
  ).toBe("To win, use it.");
});

it("repeated-word: finds the same word twice, also across a line break, but not had had or that that", () => {
  const text = "This is is odd.\nThe the end. He had had it, that that works. 11 11";
  const found = run(text, ["repeated-word"]).findings;
  expect(found.map((f) => [f.line, f.column, f.severity])).toEqual([
    [1, 6, "error"],
    [2, 1, "error"],
  ]);
  expect(
    applyEdits(
      text,
      found.flatMap((f) => (f.edit ? [f.edit] : [])),
    ).text,
  ).toBe("This is odd.\nThe end. He had had it, that that works. 11 11");
});

it("long-sentence: counts words against the setting, per sentence, over list items and abbreviations", () => {
  const text = `${"word ".repeat(12).trim()}. e.g. ${"word ".repeat(5).trim()}.\n\n- ${"item ".repeat(9).trim()}\n- short`;
  expect(
    run(text, ["long-sentence"], "doc.md", none, { sentenceWords: 8 }).findings.map((f) => [
      f.line,
      f.column,
    ]),
  ).toEqual([
    [1, 1],
    [3, 3],
  ]);
  const [long] = run("a ".repeat(40), ["long-sentence"]).findings;
  expect(long?.message).toContain("40 words in one sentence (the limit is 30)");
  expect(sentences("One. Two e.g. three. Four").length).toBe(3);
});

it("terminology: the glossary decides, ignoring a term inside the preferred one", () => {
  const glossary = new Map([
    ["log in", "sign in"],
    ["login", "sign in"],
  ]);
  const text = "Please Log in. Then sign in, or open the Login page.\nUse the sign-in login.";
  const found = run(text, ["terminology"], "doc.md", { ...none, glossary }).findings;
  expect(found.map((f) => [f.excerpt, f.edit?.text])).toEqual([
    ["Log in", "Sign in"],
    ["Login", "Sign in"],
    ["login", "sign in"],
  ]);
  const inside = run("Please sign in to log in.", ["terminology"], "doc.md", {
    ...none,
    glossary,
  }).findings;
  expect(inside.map((f) => f.excerpt)).toEqual(["log in"]);
});

it("spelling: unknown words with suggestions, but not identifiers, names, inflections or dictionary words", () => {
  const text =
    "We recieve the pluign config, Anthropic, camelCase, foo_bar and src/utils.ts. Teh files are tested.";
  const found = run(text, ["spelling"]).findings;
  expect(found.map((f) => f.excerpt)).toEqual(["recieve", "pluign"]);
  expect(found[0]?.edit?.text).toBe("receive");
  expect(found[1]?.edit?.text).toBe("plugin");
  const dictionary = new Set(["pluign"]);
  expect(
    run(text, ["spelling"], "doc.md", { ...none, dictionary }).findings.map((f) => f.excerpt),
  ).toEqual(["recieve"]);
  expect(
    run("The cats ran, running quickly; stopped; hoped; tries.", ["spelling"]).findings,
  ).toEqual([]);
});

it("mask: skips fenced and inline code, links, URLs and front matter; offsets stay", () => {
  const text =
    "---\ntitle: very very\n---\nA `very very` word, [link very](https://very.example/very) <b>very</b>.\n```\nvery very\n```\nvery very";
  const masked = mask(text, "prose");
  expect(masked.length).toBe(text.length);
  expect(run(text, ["repeated-word"]).findings.map((f) => f.line)).toEqual([8]);
  expect(masked).not.toContain("example");
});

it("code files: only comments are read, commit messages lose their # lines and trailers", () => {
  const code =
    "const very = 1; // This is is odd\n/* The the\n * end end */\nconst a = 'x x';\n# nope\n";
  expect(kindOf("src/a.ts")).toBe("code");
  expect(kindOf(".git/COMMIT_EDITMSG")).toBe("commit");
  expect(kindOf("README.md")).toBe("prose");
  expect(run(code, ["repeated-word"], "src/a.ts").findings.map((f) => [f.line, f.excerpt])).toEqual(
    [
      [1, "is is"],
      [2, "The the"],
      [3, "end end"],
    ],
  );
  const commit = "fix the the bug\n\n# the the comment\nCo-authored-by: A A <a@b.c>\n";
  expect(run(commit, ["repeated-word"], "COMMIT_EDITMSG").findings.map((f) => f.line)).toEqual([1]);
});

it("applyEdits leaves overlapping edits out", () => {
  expect(
    applyEdits("abcdef", [
      { start: 1, end: 3, text: "X" },
      { start: 2, end: 4, text: "Y" },
      { start: 4, end: 5, text: "Z" },
    ]),
  ).toEqual({ text: "aXdZf", applied: 2 });
});

it("settings: rules, sentenceWords and the lists are validated; spelling is off by default", () => {
  expect(configuration(null).rules).not.toContain("spelling");
  expect(RULES).toContain("spelling");
  for (const bad of [
    { rules: ["nope"] },
    { sentenceWords: 2 },
    { surprise: 1 },
    { maxFindings: 0 },
    { glossaryPath: 3 },
    { extraWeaselWords: ["a1"] },
  ])
    expect(() => configuration(bad)).toThrow(/Invalid prose-lint configuration/u);
  expect(configuration({ rules: ["passive", "passive"] }).rules).toEqual(["passive"]);
});

it("maxFindings truncates after counting", () => {
  const out = run("the the ".repeat(10), ["repeated-word"], "doc.md", none, { maxFindings: 3 });
  expect(out).toMatchObject({ total: 10, truncated: true });
  expect(out.findings).toHaveLength(3);
});

it("loadResources: the default files are optional, a named one that is missing is a note, rules that are off read nothing", () => {
  expect(loadResources("/nonexistent", configuration(null)).notes).toEqual([]);
  expect(
    loadResources("/nonexistent", configuration({ glossaryPath: "g.json" })).notes.join(" "),
  ).toContain("glossary is skipped");
  expect(
    loadResources("/nonexistent", configuration({ rules: ["passive"], glossaryPath: "g.json" }))
      .notes,
  ).toEqual([]);
});
