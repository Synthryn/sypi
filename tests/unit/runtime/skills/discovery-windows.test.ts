import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import type * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { discoverSkillMetadata } from "../../../../packages/runtime/src/skills/discovery.ts";

// Windows has neither flag.
vi.mock("node:fs", async (original) => {
  const real = await original<typeof fs>();
  return { ...real, constants: { O_RDONLY: real.constants.O_RDONLY } };
});

const platform = Object.getOwnPropertyDescriptor(process, "platform");
let base = "";
afterEach(async () => {
  if (platform) Object.defineProperty(process, "platform", platform);
  await rm(base, { recursive: true, force: true });
});

it("finds skills on Windows, and still none through a link", async () => {
  base = await mkdtemp(join(tmpdir(), "skill-windows-"));
  const root = join(base, "skills");
  for (const folder of [join(root, "reader"), join(base, "outside", "linked")]) {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "SKILL.md"), "---\nname: reader\ndescription: Reads.\n---\n");
  }
  await symlink(join(base, "outside", "linked"), join(root, "linked"));
  Object.defineProperty(process, "platform", { value: "win32" });
  const result = await discoverSkillMetadata({
    declaredRoots: [root],
    effectiveEnabledSkillIds: ["reader", "linked"],
  });
  expect(result.skills.map((skill) => skill.metadata.name)).toEqual(["reader"]);
  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({ skillId: "linked", reason: "unsafe-path" }),
  );
});
