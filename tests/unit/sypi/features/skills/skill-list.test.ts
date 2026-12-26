import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { listSkills } from "../../../../../apps/sypi/src/runtime/skills.ts";

it("lists a description written over several lines", async () => {
  const root = await mkdtemp(join(tmpdir(), "skill-list-"));
  try {
    await mkdir(join(root, "review"));
    await writeFile(
      join(root, "review", "SKILL.md"),
      "---\nname: review\ndescription: >\n  Reviews a change\n  for mistakes.\n---\nReview it.\n",
    );

    const [listed] = await listSkills(root, ["."]);

    expect(listed?.description).toBe("Reviews a change for mistakes.");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
