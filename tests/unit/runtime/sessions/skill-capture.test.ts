import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { captureSkillInstructions } from "../../../../packages/runtime/src/sessions/file-execution-skills.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function workspace(skills: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "skill-capture-"));
  roots.push(root);
  for (const [name, document] of Object.entries(skills)) {
    await mkdir(join(root, "skills", name), { recursive: true });
    await writeFile(join(root, "skills", name, "SKILL.md"), document);
  }
  return root;
}

const skill = (name: string, extra = "") =>
  `---\nname: ${name}\ndescription: Does ${name}.\n${extra}---\nRun ${name}.\n`;

const capture = (root: string, selectedSkillIds: string[], requireAll = false) =>
  captureSkillInstructions({
    workspaceRoot: root,
    selectedSkillIds,
    requireAll,
    policy: { grants: [{ id: "skills", directory: "skills", operations: ["read"] }] },
    owner: {
      requestEdit: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
  });

it("leaves out and names a bad skill without losing the good ones", async () => {
  const root = await workspace({
    good: skill("good", "allowed-tools:\n  - Read\n  - Grep\n"),
    broken: "no front matter",
  });
  const outside = await workspace({ escaped: skill("escaped") });
  await symlink(join(outside, "skills", "escaped"), join(root, "skills", "escaped"));

  const captured = await capture(root, ["broken", "good", "escaped", "absent"]);

  expect(captured.status).toBe("ready");
  expect(captured.skills.map((entry) => entry.skillId)).toEqual(["good"]);
  expect(captured.skipped?.map((entry) => entry.skillId)).toEqual(["broken", "escaped", "absent"]);
  expect(captured.skipped?.find((entry) => entry.skillId === "absent")?.reason).toBe("not found");
});

it("refuses the whole selection when the launch named a skill that cannot load", async () => {
  const root = await workspace({ good: skill("good") });

  const captured = await capture(root, ["good", "absent"], true);

  expect(captured.status).toBe("unavailable");
  expect(captured.skills).toEqual([]);
});
