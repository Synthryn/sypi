import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { expandSkillInvocations } from "../../../../../apps/sypi/src/features/composer/skill-invoke.ts";
import { listSkills } from "../../../../../apps/sypi/src/runtime/skills.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-skill-"));
  roots.push(root);
  for (const [folder, text] of [
    [".agents/skills/lint", "---\nname: lint\ndescription: from agents\n---\nagents body"],
    [".claude/skills/lint", "---\nname: lint\ndescription: from claude\n---\nclaude body"],
    [".agents/skills/ship", "---\nname: ship\ndescription: Ship it\n---\nRun scripts/go.sh"],
  ] as const) {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, "SKILL.md"), text);
  }
  return root;
}

describe("skill roots that share a name", () => {
  it("lists each as <root-namespace>/<name> and leaves unique names alone", async () => {
    const root = workspace();
    const skills = await listSkills(root, [".agents/skills", ".claude/skills"]);
    expect(
      skills
        .map((s) => [s.name, s.description])
        .toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual([
      ["agents/lint", "from agents"],
      ["claude/lint", "from claude"],
      ["ship", "Ship it"],
    ]);
  });
});

describe("/skill:<name> invocation", () => {
  it("sends the whole body with its folder and the user's words, mid-prompt too", async () => {
    const root = workspace();
    const skills = await listSkills(root, [".agents/skills"]);
    const result = await expandSkillInvocations("please /skill:ship now  to prod", skills, "/");
    expect(result).toMatchObject({ ok: true, used: ["ship"] });
    const text = result?.ok === true ? result.text : "";
    expect(text).toContain("Run scripts/go.sh");
    expect(text).not.toContain("description:");
    expect(text).toContain(`[Skill directory: ${join(root, ".agents/skills/ship")}]`);
    expect(text.endsWith("User: please now to prod")).toBe(true);
  });

  it("refuses an unknown skill and ignores prompts that invoke none", async () => {
    expect(await expandSkillInvocations("/skill:nope hi", [], "/")).toEqual({
      ok: false,
      reason: 'no skill named "nope"',
    });
    expect(await expandSkillInvocations("path/skill:x is text", [], "/")).toBeUndefined();
  });
});
