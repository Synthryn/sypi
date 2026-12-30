import { describe, expect, it } from "vitest";
import {
  applyEdit,
  editToolDescription,
  clearRunEditFormat,
  modelFileView,
  runFileView,
  setRunEditFormat,
  DEFAULT_MODEL_FORMATS,
  EDIT_FORMATS,
  type EditFormatPolicy,
  hashlineView,
  parseEditFormatPolicy,
  resolveEditFormat,
} from "../../../../../packages/runtime/src/tools/edit-formats/index.ts";
import { lineHash } from "../../../../../packages/runtime/src/tools/edit-formats/hashline.ts";

const SOURCE = "alpha\nbeta\ngamma\ndelta\n";
const anchor = (n: number, line: string) => `${n}#${lineHash(line)}`;
const refused = (format: Parameters<typeof applyEdit>[0], text: string, payload: string) => {
  const result = applyEdit(format, text, payload);
  if (result.ok) throw new Error(`expected a refusal, got ${JSON.stringify(result.text)}`);
  return result.reason;
};
const applied = (format: Parameters<typeof applyEdit>[0], text: string, payload: string) => {
  const result = applyEdit(format, text, payload);
  if (!result.ok) throw new Error(result.reason);
  return result.text;
};

describe("hashline", () => {
  it("shows numbered, hashed lines and applies replace, delete, insert", () => {
    expect(hashlineView(SOURCE).split("\n")[1]).toBe(`2#${lineHash("beta")}|beta`);
    const payload = [
      `replace ${anchor(2, "beta")}`,
      "+BETA",
      "+beta2",
      `delete ${anchor(3, "gamma")}`,
      `after ${anchor(4, "delta")}`,
      "+omega",
      "prepend",
      "+first",
    ].join("\n");
    expect(applied("hashline", SOURCE, payload)).toBe("first\nalpha\nBETA\nbeta2\ndelta\nomega\n");
  });

  it("replaces a range", () => {
    const payload = `replace ${anchor(2, "beta")}..${anchor(3, "gamma")}\n+middle`;
    expect(applied("hashline", SOURCE, payload)).toBe("alpha\nmiddle\ndelta\n");
  });

  it("refuses an anchor whose line changed, naming the line", () => {
    const stale = `replace ${anchor(2, "beta")}\n+x`;
    expect(refused("hashline", "alpha\nbeta changed\ngamma\n", stale)).toMatch(/line 2 changed/u);
  });

  it("refuses a line past the end, overlapping edits and malformed payloads", () => {
    expect(refused("hashline", SOURCE, `delete 9#abc`)).toMatch(/line 9 does not exist/u);
    const overlap = `replace ${anchor(2, "beta")}..${anchor(3, "gamma")}\n+x\ndelete ${anchor(3, "gamma")}`;
    expect(refused("hashline", SOURCE, overlap)).toMatch(/overlap/u);
    expect(refused("hashline", SOURCE, "nonsense")).toMatch(/unrecognised/u);
    expect(refused("hashline", SOURCE, `replace ${anchor(1, "alpha")}`)).toMatch(/no \+ lines/u);
  });

  it("keeps CRLF files CRLF", () => {
    const payload = `replace ${anchor(1, "alpha")}\n+A`;
    expect(applied("hashline", "alpha\r\nbeta\r\n", payload)).toBe("A\r\nbeta\r\n");
  });
});

describe("patch", () => {
  it("applies a unified diff, finding the hunk even when line numbers drifted", () => {
    const diff = "--- a/f\n+++ b/f\n@@ -9,3 +9,3 @@\n beta\n-gamma\n+GAMMA\n delta\n";
    expect(applied("patch", SOURCE, diff)).toBe("alpha\nbeta\nGAMMA\ndelta\n");
  });

  it("refuses a hunk whose lines are not in the file", () => {
    expect(refused("patch", SOURCE, "@@ -1,1 +1,1 @@\n-missing\n+x\n")).toMatch(/does not apply/u);
  });

  it("refuses an ambiguous hunk but takes the one at the declared line", () => {
    const text = "x\nsame\ny\nsame\nz\n";
    expect(refused("patch", text, "@@ -9,1 +9,1 @@\n-same\n+one\n")).toMatch(/ambiguous/u);
    expect(applied("patch", text, "@@ -4,1 +4,1 @@\n-same\n+two\n")).toBe("x\nsame\ny\ntwo\nz\n");
  });

  it("inserts without context after the declared line and rejects non-diffs", () => {
    expect(applied("patch", SOURCE, "@@ -1,0 +2,1 @@\n+new\n")).toBe(
      "alpha\nnew\nbeta\ngamma\ndelta\n",
    );
    expect(refused("patch", SOURCE, "just words")).toMatch(/hunk header/u);
  });

  it("keeps the file's own context lines when a hunk is placed by similarity", () => {
    const text = "function f() {\n\tconst a = 1;\n\tconst b = 2;\n\treturn a;\n}\n";
    const diff =
      "@@ -1,3 +1,3 @@\n     const a = 1;\n-    const b = 2;\n+    const b = 3;\n     return a;\n";
    const result = applyEdit("patch", text, diff, { fuzzy: { threshold: 1 } });
    if (!result.ok) throw new Error(result.reason);
    expect(result.text).toBe("function f() {\n\tconst a = 1;\n    const b = 3;\n\treturn a;\n}\n");
    expect(refused("patch", text, diff)).toMatch(/does not apply/u);
  });

  it("refuses a similarity-placed hunk whose context differs in content, and several candidates", () => {
    const fuzzy = { fuzzy: { threshold: 0.5 } };
    const text = "\tconst a = 1;\n\tconst b = 2;\n\treturn a;\n";
    const wrong =
      "@@ -1,3 +1,3 @@\n     const a = 9;\n-    const b = 2;\n+    const b = 3;\n     return a;\n";
    const result = applyEdit("patch", text, wrong, fuzzy);
    expect(result.ok).toBe(false);
    const twice = "\tx = 1;\n\ty = 1;\n\tx = 1;\n\ty = 1;\n";
    const ambiguous = applyEdit(
      "patch",
      twice,
      "@@ -3,2 +3,2 @@\n     x = 1;\n-    y = 1;\n+    y = 2;\n",
      {
        fuzzy: { threshold: 1 },
      },
    );
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.ok ? "" : ambiguous.reason).toMatch(/ambiguous/u);
  });
});

const block = (search: string, replace: string) =>
  `<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE`;

describe("search/replace", () => {
  it("applies blocks in order", () => {
    const payload = `${block("beta", "B")}\n${block("gamma\ndelta", "G")}`;
    expect(applied("replace", SOURCE, payload)).toBe("alpha\nB\nG\n");
  });

  it("keeps the file's own lines around a similarity-placed replacement", () => {
    const text = "\tconst a = 1;\n\tconst b = 2;\n\treturn a;\n";
    const payload = block(
      "  const a = 1;\n  const b = 2;\n  return a;",
      "  const a = 1;\n  const b = 3;\n  return a;",
    );
    const result = applyEdit("replace", text, payload, { fuzzy: { threshold: 1 } });
    if (!result.ok) throw new Error(result.reason);
    expect(result.text).toBe("\tconst a = 1;\n  const b = 3;\n\treturn a;\n");
    expect(
      applyEdit("replace", text, block("  const a = 9;\n  return a;", "x"), {
        fuzzy: { threshold: 0.5 },
      }).ok,
    ).toBe(false);
  });

  it("a whitespace-insensitive deletion removes the lines with their newline, as an exact match does", () => {
    const fuzzy = { fuzzy: { threshold: 1 } };
    const run = (text: string, search: string, replace: string) => {
      const result = applyEdit("replace", text, block(search, replace), fuzzy);
      if (!result.ok) throw new Error(result.reason);
      return result.text;
    };
    expect(run("  A\nB\nC\n", "A\nB\nC", "A\nC")).toBe("  A\nC\n");
    expect(run("x\n  A\nB\nC", "A\nB\nC", "A\nB")).toBe("x\n  A\nB");
    expect(run("x\n  A\nB\nC", "A\nB\nC", "A")).toBe("x\n  A");
    expect(run("A\nB\nC\n", "A\nB\nC", "A\nC")).toBe("A\nC\n");
  });

  it("refuses missing and ambiguous search text", () => {
    expect(refused("replace", SOURCE, block("nope", "x"))).toMatch(/not found/u);
    expect(refused("replace", "a\na\n", block("a", "b"))).toMatch(/ambiguous/u);
    expect(refused("replace", SOURCE, "no blocks")).toMatch(/no SEARCH/u);
  });
});

describe("format choice", () => {
  const model = "claude-sonnet-5";
  it("uses the table by model family and a fallback for unknown models", () => {
    expect(resolveEditFormat({ model: "gpt-5-codex", profileId: "p" })).toBe(
      DEFAULT_MODEL_FORMATS["gpt"],
    );
    expect(resolveEditFormat({ model: "Kimi-K3", profileId: "p" })).toBe("replace");
    expect(resolveEditFormat({ model, profileId: "p" })).toBe("hashline");
    expect(resolveEditFormat({ model: "acme-1", profileId: "p" })).toBe("whole");
  });

  it("lets a profile override the table and a model override beat the profile", () => {
    const policy: EditFormatPolicy = {
      profiles: { work: "patch" },
      models: { "claude-sonnet": "replace", sonnet: "whole" },
      readLineNumbers: false,
      enabled: EDIT_FORMATS,
      fuzzy: null,
      generatedNudge: "none",
      generatedBlock: "none",
      requireRead: false,
    };
    expect(resolveEditFormat({ model: "gpt-5", profileId: "work", policy })).toBe("patch");
    expect(resolveEditFormat({ model, profileId: "work", policy })).toBe("replace");
    expect(resolveEditFormat({ model, profileId: "other", policy })).toBe("replace");
    expect(resolveEditFormat({ model: "gpt-5", profileId: "other", policy })).toBe("patch");
  });

  it("validates a pushed policy", () => {
    expect(parseEditFormatPolicy({ profiles: { a: "patch" }, models: {} })).toEqual({
      profiles: { a: "patch" },
      models: {},
      readLineNumbers: false,
      enabled: EDIT_FORMATS,
      fuzzy: null,
      generatedNudge: "none",
      generatedBlock: "none",
      requireRead: false,
    });
    expect(
      parseEditFormatPolicy({ profiles: {}, models: {}, readLineNumbers: true })?.readLineNumbers,
    ).toBe(true);
    expect(() =>
      parseEditFormatPolicy({ profiles: {}, models: {}, readLineNumbers: "yes" }),
    ).toThrow("invalid edit format policy");
    expect(() => parseEditFormatPolicy({ profiles: { a: "diff" }, models: {} })).toThrow(
      "invalid edit format policy",
    );
    expect(() => parseEditFormatPolicy({ profiles: {} })).toThrow("invalid edit format policy");
  });

  it("numbers a read only when asked, and never over the hashline anchors", () => {
    setRunEditFormat("n1", "patch", true);
    setRunEditFormat("n2", "patch");
    setRunEditFormat("n3", "hashline", true);
    expect(runFileView("n1", "a\nb\n")).toBe("1\ta\n2\tb\n");
    expect(runFileView("n2", "a\nb\n")).toBe("a\nb\n");
    expect(runFileView("n3", "a\n")).toBe(modelFileView("hashline", "a\n"));
    for (const id of ["n1", "n2", "n3"]) clearRunEditFormat(id);
  });
});

describe("quoting a line in a refusal", () => {
  it.each(["hashline", "patch"] as const)("never cuts a token in half (%s)", (format) => {
    const token = `sk-${"A1b2C3d4".repeat(6)}`;
    const reason = refused(format, SOURCE, `bogus ${"x".repeat(38)} ${token}`);
    expect(reason).toContain("bogus");
    expect(reason).not.toContain("sk-");
  });
});

// The example in a format's description, so what the model copies is something the parser takes.
const example = (format: "replace" | "patch") =>
  (editToolDescription(format) ?? "").split("Example `replacement`:\n")[1] ?? "";

describe("what the model is told", () => {
  const file = "function total() {\n  return 1;\n}\n";
  const changed = "function total() {\n  return 2;\n}\n";
  it.each(["replace", "patch"] as const)("gives a %s example that applies as written", (format) => {
    expect(applied(format, file, example(format))).toBe(changed);
  });

  it("gives hashline and patchset examples in the shape their parsers take", () => {
    expect(editToolDescription("hashline")).toContain("\nreplace 12#abc\n+");
    expect(editToolDescription("patchset")).toContain("\n*** Begin Patch\n*** Update File: ");
  });

  it("forgives blanks after a marker without choosing between two places", () => {
    const spaced = "<<<<<<< SEARCH \nalpha\n======= \nomega\n>>>>>>> REPLACE";
    expect(applied("replace", SOURCE, spaced)).toBe("omega\nbeta\ngamma\ndelta\n");
    refused("replace", "alpha\nalpha\n", spaced);
  });

  it("tells a model that sent only the new lines what a block looks like", () => {
    expect(refused("replace", file, "  return 2;\n")).toContain("`<<<<<<< SEARCH`");
  });
});

describe("search/replace payload edges", () => {
  it("refuses a half-read payload instead of applying part of it", () => {
    const payload =
      "<<<<<<< SEARCH\nalpha\n=======\none\n>>>>>>> REPLACE\n<<<<<<< SEARCH\nbeta\n=======\ntwo\n";
    expect(applyEdit("replace", "alpha\nbeta\n", payload).ok).toBe(false);
  });

  it.each([
    ["is indented", "  <<<<<<< SEARCH\n  beta\n  =======\n  two\n  >>>>>>> REPLACE"],
    ["has three cut-short markers", "<<<<<< SEARCH\nbeta\n======\ntwo\n>>>>>> REPLACE"],
    ["has an indented end marker", "<<<<<<< SEARCH\nbeta\n=======\ntwo\n  >>>>>>> REPLACE"],
  ])("refuses the payload when a later block %s", (_shape, second) => {
    const payload = `<<<<<<< SEARCH\nalpha\n=======\none\n>>>>>>> REPLACE\n${second}`;
    expect(refused("replace", "alpha\nbeta\n", payload)).toContain("malformed");
  });

  it("removes the line break with a deleted line", () => {
    const payload = "<<<<<<< SEARCH\nbeta\n=======\n>>>>>>> REPLACE";
    expect(applyEdit("replace", "alpha\nbeta\ngamma\n", payload)).toEqual({
      ok: true,
      text: "alpha\ngamma\n",
    });
  });
});
