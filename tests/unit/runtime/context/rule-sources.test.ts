import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { loadRuleFiles } from "../../../../packages/runtime/src/context/rule-files.ts";

let root: string;
const put = async (path: string, text: string) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
};
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rule-sources-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("reads CLAUDE.md where a folder has no AGENTS.md, and only there", async () => {
  await put("CLAUDE.md", "Claude only.");
  const alone = await loadRuleFiles(root, ["AGENTS.md"], { walkUp: false });
  expect(alone.text).toContain("Claude only.");
  expect(alone.sources.map((s) => s.id)).toContain(
    "CLAUDE.md (read because this folder has no AGENTS.md)",
  );

  await put("AGENTS.md", "Agents.");
  const both = await loadRuleFiles(root, ["AGENTS.md"], { walkUp: false });
  expect(both.text).not.toContain("Claude only.");
  expect(both.sources).toContainEqual({
    kind: "rule-file-skipped",
    id: "CLAUDE.md (present, not turned on)",
  });
});

it("reads the other tools' rule folders with their own path lists", async () => {
  await put(".claude/rules/a.md", "Claude rule.");
  await put(".windsurf/rules/b.md", "Windsurf rule.");
  await put(".github/instructions/c.instructions.md", '---\napplyTo: "**/*.none"\n---\nCopilot.');
  const rules = await loadRuleFiles(
    root,
    [".claude/rules", ".windsurf/rules", ".github/instructions"],
    { walkUp: false },
  );
  expect(rules.text).toContain("Claude rule.");
  expect(rules.text).toContain("Windsurf rule.");
  expect(rules.text).not.toContain("Copilot.");
});

it("reads local and override files and nested cursor rules when turned on", async () => {
  await put(".claude/CLAUDE.md", "Folder Claude.");
  await put("CLAUDE.local.md", "Local Claude.");
  await put("AGENTS.override.md", "Override.");
  await put(".cursor/rules/web/a.mdc", "---\nalwaysApply: true\n---\nNested rule.");
  const rules = await loadRuleFiles(
    root,
    [".claude/CLAUDE.md", "CLAUDE.local.md", "AGENTS.override.md", ".cursor/rules"],
    { walkUp: false },
  );
  for (const text of ["Folder Claude.", "Local Claude.", "Override.", "Nested rule."])
    expect(rules.text).toContain(text);
});
