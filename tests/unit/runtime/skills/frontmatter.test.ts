import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseRoleFile } from "../../../../packages/runtime/src/sessions/child-role-files.ts";
import { discoverSkillMetadata } from "../../../../packages/runtime/src/skills/discovery.ts";

const DOCUMENT = `---
name: review
description: >
  Reviews a change
  for mistakes.
allowed-tools:
  - Read
  - Grep
---
Review it.
`;

it("reads folded text and lists the same way for discovery and role files", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "frontmatter-")));
  try {
    await mkdir(join(root, "review"));
    await writeFile(join(root, "review", "SKILL.md"), DOCUMENT);
    await mkdir(join(root, "bad"));
    await writeFile(join(root, "bad", "SKILL.md"), "---\nname: other\ndescription: x\n---\n");

    const found = await discoverSkillMetadata({
      declaredRoots: [root],
      effectiveEnabledSkillIds: ["review", "bad"],
    });
    expect(found.skills.map((skill) => skill.metadata.allowedTools)).toEqual(["Read, Grep"]);
    expect(found.diagnostics).toContainEqual(
      expect.objectContaining({ skillId: "bad", detail: `name must be "bad", the folder's name` }),
    );

    expect(
      parseRoleFile("r.md", "---\nname: r\ntools:\n  - read\n  - grep\n---\nBody"),
    ).toMatchObject({ tools: ["read", "grep"] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps the plain lines of front matter that is not valid YAML", () => {
  expect(
    parseRoleFile("r.md", "---\nname: r\ndescription: Use when: reviewing\n---\nBody"),
  ).toMatchObject({ name: "r", label: "Use when: reviewing" });
});
