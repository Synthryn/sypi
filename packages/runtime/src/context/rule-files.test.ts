import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contextSettings } from "../profiles/context-settings.ts";
import {
  MAX_RULE_FILE_BYTES,
  RULE_FILE_SOURCES,
  loadRuleFiles,
  parseRuleFileSetting,
  withRuleFiles,
} from "./rule-files.ts";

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
});
