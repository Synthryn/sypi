import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importedSkillsDirectory } from "../../../../apps/sypi/src/config/home.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";

const roots = (skills?: Record<string, unknown>, composer?: Record<string, unknown>): string[] =>
  testConfig({
    ...(skills ? { skills } : {}),
    ...(composer ? { composer } : {}),
  }).composer.skillRoots.split(",");

describe("skills.sources", () => {
  it("adds only the folders switched on, after composer.skillRoots, with ~/ made absolute", () => {
    const base = roots();
    expect(base).not.toContain(".claude/skills");
    expect(
      roots(
        { sources: { ".claude/skills": true, "~/.agents/skills": true } },
        { skillRoots: "own" },
      ),
    ).toEqual([
      "own",
      ".claude/skills",
      join(homedir(), ".agents/skills"),
      importedSkillsDirectory(),
    ]);
  });

  it("lists a root once, and refuses a folder it does not know", () => {
    expect(
      roots({ sources: { ".claude/skills": true } }, { skillRoots: ".claude/skills" }),
    ).toEqual([".claude/skills", importedSkillsDirectory()]);
    expect(() => roots({ sources: { "/etc": true } })).toThrow(/not one of/u);
    expect(() => roots({ sources: { ".claude/skills": "yes" } })).toThrow(/true or false/u);
  });
});
