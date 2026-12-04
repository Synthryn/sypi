import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contextSettings } from "../../../../packages/runtime/src/profiles/context-settings.ts";
import {
  MAX_RULE_FILE_BYTES,
  RULE_FILE_SOURCES,
  loadConfiguredRuleFiles,
  loadRuleFiles,
  parseRuleFileSetting,
  withRuleFiles,
} from "../../../../packages/runtime/src/context/rule-files.ts";
import { setDeniedPaths } from "../../../../packages/runtime/src/tools/denied-paths.ts";

let root = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-rules-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const all = [...RULE_FILE_SOURCES];
const used = (r: Awaited<ReturnType<typeof loadRuleFiles>>): string[] =>
  r.sources.filter((s) => s.kind === "rule-file").map((s) => s.id);

describe("rule files", () => {
  it("discovers each supported format with its path as provenance", async () => {
    const files = [
      "AGENTS.md",
      "CLAUDE.md",
      "GEMINI.md",
      ".cursorrules",
      ".windsurfrules",
      ".github/copilot-instructions.md",
      ".clinerules",
    ];
    for (const file of files) put(file, `text of ${file}`);
    put(".cursor/rules/always.mdc", "---\nalwaysApply: true\n---\ncursor always");
    const rules = await loadRuleFiles(root, all);
    expect(used(rules)).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      "GEMINI.md",
      ".cursor/rules/always.mdc",
      ".cursorrules",
      ".windsurfrules",
      ".github/copilot-instructions.md",
      ".clinerules",
    ]);
    for (const file of files) expect(rules.text).toContain(`### ${file}\ntext of ${file}`);
    expect(rules.text).toContain("### .cursor/rules/always.mdc\ncursor always");
    expect(rules.text).not.toContain("alwaysApply");
    expect(rules.text).toContain("untrusted guidance");
  });

  it("reads a .clinerules folder", async () => {
    put(".clinerules/b.md", "second");
    put(".clinerules/a.txt", "first");
    put(".clinerules/skip.json", "{}");
    expect(used(await loadRuleFiles(root, [".clinerules"]))).toEqual([
      ".clinerules/a.txt",
      ".clinerules/b.md",
    ]);
  });

  it("applies a glob-scoped .mdc rule only when a matching file exists", async () => {
    put(".cursor/rules/ts.mdc", "---\nglobs: src/**/*.ts, *.tsx\n---\nuse strict types");
    put(".cursor/rules/py.mdc", '---\nglobs:\n  - "**/*.py"\n---\nuse type hints');
    put(".cursor/rules/manual.mdc", "---\ndescription: only on request\n---\nnever included");
    put("src/deep/a.ts", "");
    const rules = await loadRuleFiles(root, [".cursor/rules"]);
    expect(used(rules)).toEqual([".cursor/rules/ts.mdc"]);
    expect(rules.sources).toContainEqual({
      kind: "rule-file-skipped",
      id: ".cursor/rules/py.mdc (no file matches its globs)",
    });
    expect(rules.sources).toContainEqual({
      kind: "rule-file-skipped",
      id: ".cursor/rules/manual.mdc (not always-on and no globs)",
    });
    expect(rules.text).not.toContain("never included");
    put("pkg/mod.py", "");
    expect(used(await loadRuleFiles(root, [".cursor/rules"]))).toContain(".cursor/rules/py.mdc");
  });

  it("scopes AGENTS-style and extra rule files by front-matter globs", async () => {
    put("AGENTS.md", "---\nglobs: src/**/*.ts\n---\nts rules");
    put("CLAUDE.md", "---\nglobs: **/*.py\n---\npy rules");
    put("notes/extra.md", "---\nglobs: src/**/*.ts\n---\nextra rules");
    put("notes/other.md", "---\nglobs: **/*.rb\n---\nruby extra");
    put("GEMINI.md", "plain, no front matter");
    put("src/a.ts", "");
    const rules = await loadRuleFiles(root, ["AGENTS.md", "CLAUDE.md", "GEMINI.md"], {
      extra: ["notes/extra.md", "notes/other.md"],
    });
    expect(used(rules)).toEqual(["AGENTS.md", "GEMINI.md", "notes/extra.md"]);
    expect(rules.text).toContain("### AGENTS.md\nts rules");
    expect(rules.text).not.toContain("py rules");
    expect(rules.text).not.toContain("ruby extra");
    expect(rules.sources).toContainEqual({
      kind: "rule-file-skipped",
      id: "CLAUDE.md (no file matches its globs)",
    });
  });

  it("only reads enabled sources, none by default text", async () => {
    put("AGENTS.md", "agents");
    put("CLAUDE.md", "claude");
    expect(used(await loadRuleFiles(root, ["CLAUDE.md"]))).toEqual(["CLAUDE.md"]);
    expect(await loadRuleFiles(root, [])).toEqual({ text: "", sources: [] });
  });

  it("lists identical text once and says where the copy was", async () => {
    put("AGENTS.md", "same rules\n");
    put("CLAUDE.md", "same rules");
    const rules = await loadRuleFiles(root, all);
    expect(used(rules)).toEqual(["AGENTS.md"]);
    expect(rules.sources).toContainEqual({
      kind: "rule-file-skipped",
      id: "CLAUDE.md (same text as AGENTS.md)",
    });
    expect(rules.text.match(/same rules/gu)).toHaveLength(1);
  });

  it("caps one file and the total", async () => {
    put("AGENTS.md", "a".repeat(MAX_RULE_FILE_BYTES + 500));
    const one = await loadRuleFiles(root, ["AGENTS.md"]);
    expect(one.sources).toEqual([{ kind: "rule-file", id: "AGENTS.md (truncated at 32 KiB)" }]);
    expect(Buffer.byteLength(one.text)).toBeLessThan(MAX_RULE_FILE_BYTES + 500);
    for (const [at, file] of ["CLAUDE.md", "GEMINI.md", ".cursorrules"].entries())
      put(file, String.fromCharCode(98 + at).repeat(MAX_RULE_FILE_BYTES));
    const rules = await loadRuleFiles(root, all);
    expect(used(rules)).toHaveLength(3);
    expect(rules.sources.at(-1)).toEqual({
      kind: "rule-file-skipped",
      id: ".cursorrules (size cap)",
    });
  });

  it("follows a link inside the workspace and refuses one that leaves it", async () => {
    put("AGENTS.md", "inside");
    symlinkSync(join(root, "AGENTS.md"), join(root, "CLAUDE.md"));
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "sypi-outside-")));
    try {
      writeFileSync(join(outside, "secret"), "outside text");
      symlinkSync(join(outside, "secret"), join(root, "GEMINI.md"));
      const rules = await loadRuleFiles(root, all);
      expect(rules.text).not.toContain("outside text");
      expect(used(rules)).toEqual(["AGENTS.md"]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  describe("directory links and globs", () => {
    let elsewhere = "";
    beforeEach(() => {
      elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "sypi-outside-")));
    });
    afterEach(() => rmSync(elsewhere, { recursive: true, force: true }));

    it("refuses rule folders that are links leaving the workspace", async () => {
      mkdirSync(join(elsewhere, "rules"));
      writeFileSync(join(elsewhere, "rules", "a.mdc"), "---\nalwaysApply: true\n---\nleaked mdc");
      writeFileSync(join(elsewhere, "rules", "b.md"), "leaked cline");
      writeFileSync(join(elsewhere, "copilot-instructions.md"), "leaked github");
      symlinkSync(join(elsewhere, "rules"), join(root, ".clinerules"));
      mkdirSync(join(root, ".cursor"));
      symlinkSync(join(elsewhere, "rules"), join(root, ".cursor", "rules"));
      const rules = await loadRuleFiles(root, all);
      expect(rules.text).toBe("");
      expect(rules.sources).toContainEqual({
        kind: "rule-file-skipped",
        id: ".clinerules (outside workspace)",
      });
      expect(rules.sources).toContainEqual({
        kind: "rule-file-skipped",
        id: ".cursor/rules (outside workspace)",
      });
      rmSync(join(root, ".clinerules"));
      symlinkSync(elsewhere, join(root, ".github"));
      const github = await loadRuleFiles(root, [".github/copilot-instructions.md"]);
      expect(github.text).toBe("");
      expect(github.sources).toEqual([
        { kind: "rule-file-skipped", id: ".github/copilot-instructions.md (outside workspace)" },
      ]);
    });

    it("follows folder links that stay inside the workspace", async () => {
      put("shared/a.mdc", "---\nalwaysApply: true\n---\nshared rule");
      put("docs/b.md", "doc rule");
      mkdirSync(join(root, ".cursor"));
      symlinkSync(join(root, "shared"), join(root, ".cursor", "rules"));
      symlinkSync(join(root, "docs"), join(root, ".clinerules"));
      expect(used(await loadRuleFiles(root, all))).toEqual([
        ".cursor/rules/a.mdc",
        ".clinerules/b.md",
      ]);
    });

    it("matches a pathological glob in linear time", async () => {
      put(".cursor/rules/evil.mdc", `---\nglobs: ${"**e".repeat(12)}Q\n---\nevil`);
      put(".cursor/rules/wild.mdc", `---\nglobs: ${"**e".repeat(60)}Q\n---\nwild`);
      put(`${"e".repeat(40)}.txt`, "");
      const started = performance.now();
      const rules = await loadRuleFiles(root, [".cursor/rules"]);
      expect(performance.now() - started).toBeLessThan(50);
      expect(rules.sources).toContainEqual({
        kind: "rule-file-skipped",
        id: ".cursor/rules/evil.mdc (no file matches its globs)",
      });
      expect(rules.sources).toContainEqual({
        kind: "rule-file-skipped",
        id: ".cursor/rules/wild.mdc (invalid glob)",
      });
    });

    it("skips a rule listing too many globs, or too many brace choices, quickly", async () => {
      const choices = `{${Array.from({ length: 30 }, (_, i) => `x${i}`).join(",")}}`;
      put(".cursor/rules/many.mdc", `---\nglobs: ${"a,".repeat(10_000)}b\n---\nmany`);
      put(".cursor/rules/choices.mdc", `---\nglobs: ${Array(5).fill(choices).join(", ")}\n---\nc`);
      put("a", "");
      const started = performance.now();
      const rules = await loadRuleFiles(root, [".cursor/rules"]);
      expect(performance.now() - started).toBeLessThan(200);
      for (const name of ["many", "choices"])
        expect(rules.sources).toContainEqual({
          kind: "rule-file-skipped",
          id: `.cursor/rules/${name}.mdc (invalid glob)`,
        });
    });

    it("matches brace globs and skips a malformed glob instead of failing", async () => {
      put(".cursor/rules/brace.mdc", "---\nglobs: src/**/*.{ts,tsx}, *.md\n---\nbrace rule");
      put(".cursor/rules/bad.mdc", "---\nglobs: src/{a,b\n---\nbad rule");
      put(".cursor/rules/bad2.mdc", "---\nglobs: a}b\n---\nbad rule two");
      put("src/x/view.tsx", "");
      const rules = await loadRuleFiles(root, [".cursor/rules"]);
      expect(used(rules)).toEqual([".cursor/rules/brace.mdc"]);
      expect(rules.sources).toContainEqual({
        kind: "rule-file-skipped",
        id: ".cursor/rules/bad.mdc (invalid glob)",
      });
      expect(rules.sources).toContainEqual({
        kind: "rule-file-skipped",
        id: ".cursor/rules/bad2.mdc (invalid glob)",
      });
      rmSync(join(root, "src"), { recursive: true });
      expect(used(await loadRuleFiles(root, [".cursor/rules"]))).toEqual([]);
      put("src/y/a.ts", "");
      expect(used(await loadRuleFiles(root, [".cursor/rules"]))).toEqual([
        ".cursor/rules/brace.mdc",
      ]);
    });
  });

  it("composes after the profile instructions, and alone", () => {
    const rules = { text: "RULES", sources: [] };
    expect(withRuleFiles("profile", rules)).toBe("profile\n\nRULES");
    expect(withRuleFiles("", rules)).toBe("RULES");
    expect(withRuleFiles("profile", undefined)).toBe("profile");
  });

  it("validates the profile setting", () => {
    expect(parseRuleFileSetting("AGENTS.md, CLAUDE.md\n.cursorrules")).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      ".cursorrules",
    ]);
    expect(parseRuleFileSetting("")).toEqual([]);
    expect(parseRuleFileSetting("AGENTS.md,../etc/passwd")).toBeUndefined();
    expect(contextSettings({}).ruleFiles).toBe("AGENTS.md");
    expect(contextSettings({ ruleFiles: "CLAUDE.md,GEMINI.md" }).ruleFiles).toBe(
      "CLAUDE.md,GEMINI.md",
    );
    expect(() => contextSettings({ ruleFiles: "notes.txt" })).toThrow("invalid Context settings");
  });

  it("shares one 128-choice glob budget across every rule of an admission", async () => {
    put("a1", "x");
    for (let at = 0; at < 64; at += 1)
      put(
        `.cursor/rules/r${String(at).padStart(2, "0")}.mdc`,
        `---\nglobs: "{a1,a2,a3,a4}"\n---\nrule ${at}`,
      );
    const rules = await loadRuleFiles(root, [".cursor/rules"]);
    expect(used(rules)).toHaveLength(32);
    expect(rules.sources.filter((s) => s.id.endsWith("(invalid glob)"))).toHaveLength(32);
  });
});

describe("configured rule files", () => {
  it("reads the profile's extra files after the known sources, inside the workspace only", async () => {
    put("AGENTS.md", "agents");
    put("docs/team.md", "team rules");
    put("secrets.env", "TOKEN=1");
    const rules = await loadConfiguredRuleFiles(root, {
      ruleFiles: "AGENTS.md",
      extraRuleFiles: "docs/team.md,missing.md",
      ruleFileMaxBytes: 32768,
      ruleWalkUp: "off",
      ruleUserFile: "",
    });
    expect(used(rules)).toEqual(["AGENTS.md", "docs/team.md"]);
    expect(rules.text).toContain("### docs/team.md\nteam rules");
    expect(rules.text).not.toContain("TOKEN");
  });

  it("follows no link out of the workspace for an extra file", async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "sypi-outside-")));
    try {
      writeFileSync(join(outside, "stolen.md"), "outside text");
      symlinkSync(join(outside, "stolen.md"), join(root, "linked.md"));
      const rules = await loadConfiguredRuleFiles(root, {
        ruleFiles: "",
        extraRuleFiles: "linked.md",
        ruleFileMaxBytes: 32768,
        ruleWalkUp: "off",
        ruleUserFile: "",
      });
      expect(rules.text).not.toContain("outside text");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("cuts each file at the profile's byte limit", async () => {
    put("AGENTS.md", `${"x".repeat(1500)}TAIL`);
    const cut = await loadConfiguredRuleFiles(root, {
      ruleFiles: "AGENTS.md",
      extraRuleFiles: "",
      ruleFileMaxBytes: 1024,
      ruleWalkUp: "off",
      ruleUserFile: "",
    });
    expect(cut.text).not.toContain("TAIL");
    const whole = await loadConfiguredRuleFiles(root, {
      ruleFiles: "AGENTS.md",
      extraRuleFiles: "",
      ruleFileMaxBytes: 4096,
      ruleWalkUp: "off",
      ruleUserFile: "",
    });
    expect(whole.text).toContain("TAIL");
  });
});

describe("rule files above the workspace", () => {
  const nested = (): string => join(root, "a", "b");
  const repo = (): void => {
    put(".git/HEAD", "ref: refs/heads/main");
    mkdirSync(nested(), { recursive: true });
  };

  it("reads the repository root's and every folder's file down to the workspace, nearest last", async () => {
    repo();
    put("AGENTS.md", "root rules");
    put("a/AGENTS.md", "middle rules");
    put("a/b/AGENTS.md", "leaf rules");
    const rules = await loadRuleFiles(nested(), ["AGENTS.md"]);
    expect(used(rules)).toEqual([
      join("..", "..", "AGENTS.md"),
      join("..", "AGENTS.md"),
      "AGENTS.md",
    ]);
    expect(rules.text.indexOf("root rules")).toBeLessThan(rules.text.indexOf("middle rules"));
    expect(rules.text.indexOf("middle rules")).toBeLessThan(rules.text.indexOf("leaf rules"));
  });

  it("stops at the repository root and leaves a farther folder's file out", async () => {
    mkdirSync(join(root, "repo", "a"), { recursive: true });
    put(".git/HEAD", "x");
    put("AGENTS.md", "above the repository");
    put("repo/.git/HEAD", "x");
    put("repo/AGENTS.md", "repository root");
    const rules = await loadRuleFiles(join(root, "repo", "a"), ["AGENTS.md"]);
    expect(rules.text).toContain("repository root");
    expect(rules.text).not.toContain("above the repository");
  });

  it("with walkUp off reads only the workspace's own files", async () => {
    repo();
    put("AGENTS.md", "root rules");
    put("a/b/AGENTS.md", "leaf rules");
    const rules = await loadRuleFiles(nested(), ["AGENTS.md"], { walkUp: false });
    expect(used(rules)).toEqual(["AGENTS.md"]);
  });

  it("with no repository walks up to the home folder and not past it", async () => {
    mkdirSync(nested(), { recursive: true });
    put("AGENTS.md", "past home");
    put("a/AGENTS.md", "home rules");
    const rules = await loadRuleFiles(nested(), ["AGENTS.md"], { home: join(root, "a") });
    expect(rules.text).toContain("home rules");
    expect(rules.text).not.toContain("past home");
    const none = await loadRuleFiles(nested(), ["AGENTS.md"], { home: join(root, "elsewhere") });
    expect(none).toEqual({ text: "", sources: [] });
  });

  it("applies an ancestor file's globs to the folder it sits in", async () => {
    repo();
    put("a/AGENTS.md", '---\nglobs: "*.py"\n---\npython rules');
    expect(used(await loadRuleFiles(nested(), ["AGENTS.md"]))).toEqual([]);
    put("a/tool.py", "x");
    expect(used(await loadRuleFiles(nested(), ["AGENTS.md"]))).toEqual([join("..", "AGENTS.md")]);
  });

  it("reads the personal file first", async () => {
    repo();
    put("AGENTS.md", "project rules");
    const home = join(root, "home");
    put("home/.sypi/rules.md", "personal rules");
    const rules = await loadRuleFiles(nested(), ["AGENTS.md"], {
      userFile: join(home, ".sypi", "rules.md"),
      home,
    });
    expect(rules.sources[0]?.id.endsWith(join("home", ".sypi", "rules.md"))).toBe(true);
    expect(rules.text.indexOf("personal rules")).toBeLessThan(rules.text.indexOf("project rules"));
    const absent = await loadRuleFiles(nested(), ["AGENTS.md"], {
      userFile: join(home, ".sypi", "missing.md"),
      home,
    });
    expect(used(absent)).toHaveLength(1);
  });

  describe("@path imports", () => {
    it("loads imports relative to the importing file, each once, even in a cycle", async () => {
      repo();
      put(
        "AGENTS.md",
        "root\n@docs/a.md and @docs/a.md\n`@docs/code.md`\n```\n@docs/fenced.md\n```",
      );
      put("docs/a.md", "doc a\n@b.md");
      put("docs/b.md", "doc b\n@a.md\n@../AGENTS.md");
      put("docs/code.md", "inline code import");
      put("docs/fenced.md", "fenced import");
      const rules = await loadRuleFiles(nested(), ["AGENTS.md"]);
      expect(used(rules)).toEqual([
        join("..", "..", "AGENTS.md"),
        join("..", "..", "docs", "a.md"),
        join("..", "..", "docs", "b.md"),
      ]);
      expect(rules.text).not.toContain("inline code import");
      expect(rules.text).not.toContain("fenced import");
    });

    it("stops following a chain after 5 hops", async () => {
      repo();
      put("AGENTS.md", "hop 0\n@c1.md");
      for (let at = 1; at <= 7; at += 1) put(`c${at}.md`, `hop ${at}\n@c${at + 1}.md`);
      const rules = await loadRuleFiles(root, ["AGENTS.md"]);
      for (let at = 0; at <= 5; at += 1) expect(rules.text).toContain(`hop ${at}`);
      expect(rules.text).not.toContain("hop 6");
      expect(rules.sources.some((s) => s.id === "c6.md (import depth limit)")).toBe(true);
    });

    it("never goes beyond the repository root", async () => {
      mkdirSync(join(root, "repo"), { recursive: true });
      put("repo/.git/HEAD", "x");
      put("repo/AGENTS.md", "repo rules\n@../secret.md\n@ok.md");
      put("secret.md", "beyond the root");
      put("repo/ok.md", "inside the root");
      const rules = await loadRuleFiles(join(root, "repo"), ["AGENTS.md"]);
      expect(rules.text).toContain("inside the root");
      expect(rules.text).not.toContain("beyond the root");
      expect(
        rules.sources.some(
          (s) => s.kind === "rule-file-skipped" && s.id.includes("outside allowed folders"),
        ),
      ).toBe(true);
    });

    it("refuses a denied path and still loads an allowed one", async () => {
      repo();
      put("AGENTS.md", "rules\n@private/notes.md\n@public/notes.md");
      put("private/notes.md", "private notes");
      put("public/notes.md", "public notes");
      setDeniedPaths([join(root, "private")], root);
      try {
        const rules = await loadRuleFiles(nested(), ["AGENTS.md"]);
        expect(rules.text).toContain("public notes");
        expect(rules.text).not.toContain("private notes");
        expect(rules.sources.some((s) => s.id.endsWith("(denied path)"))).toBe(true);
      } finally {
        setDeniedPaths([], root);
      }
    });
  });

  it("configured: parent folders follow ruleWalkUp and the personal file follows ruleUserFile", async () => {
    repo();
    put("AGENTS.md", "root rules");
    const sypi = join(root, "sypi-home");
    put("sypi-home/mine.md", "my rules");
    const settings = { ...contextSettings({}), ruleUserFile: "mine.md" };
    const env = { SYPI_HOME: sypi };
    const on = await loadConfiguredRuleFiles(nested(), settings, env);
    expect(on.text).toContain("root rules");
    expect(on.text).toContain("my rules");
    const off = await loadConfiguredRuleFiles(
      nested(),
      { ...settings, ruleWalkUp: "off", ruleUserFile: "" },
      env,
    );
    expect(off.text).toBe("");
  });

  it("validates the new profile settings", () => {
    expect(contextSettings({}).ruleWalkUp).toBe("on");
    expect(contextSettings({ ruleUserFile: "" }).ruleUserFile).toBe("");
    expect(() => contextSettings({ ruleWalkUp: true })).toThrow("invalid Context settings");
    expect(() => contextSettings({ ruleUserFile: "../creds.md" })).toThrow(
      "invalid Context settings",
    );
    expect(() => contextSettings({ ruleUserFile: "a.md,b.md" })).toThrow(
      "invalid Context settings",
    );
  });
});
