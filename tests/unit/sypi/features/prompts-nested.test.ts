import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  argumentHint,
  expandTemplate,
  findTemplate,
  loadTemplates,
} from "../../../../apps/sypi/src/features/prompts/templates.ts";

it("reads command sub-folders, the top file winning a name, and follows no link", async () => {
  const root = await mkdtemp(join(tmpdir(), "prompts-"));
  const outside = await mkdtemp(join(tmpdir(), "outside-"));
  await writeFile(join(outside, "secret.md"), "secret");
  await mkdir(join(root, "git"));
  await writeFile(join(root, "git", "commit.md"), "nested");
  await writeFile(join(root, "git", "fix.md"), "nested fix");
  await writeFile(join(root, "fix.md"), "top fix");
  await symlink(outside, join(root, "linked"));
  const found = await loadTemplates([{ path: root, source: "project" }]);
  expect(found.map((t) => t.name).toSorted()).toEqual(["commit", "fix", "fix"]);
  expect(findTemplate(found, "fix")?.body).toBe("top fix");
  await rm(root, { recursive: true });
  await rm(outside, { recursive: true });
});

it("fills $ARGUMENTS[N] counting from 0", () => {
  const body = "move $ARGUMENTS[0] to $ARGUMENTS[1]; all: $ARGUMENTS";
  expect(expandTemplate(body, ["a", "b"])).toBe("move a to b; all: a b");
  expect(argumentHint({ arguments: "", body })).toBe("$1 $2 $ARGUMENTS");
});
