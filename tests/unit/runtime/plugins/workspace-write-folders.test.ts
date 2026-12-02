import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  createWriteBackend,
  describeWrite,
} from "../../../../packages/runtime/src/plugins/backends/workspace-files.ts";
import type { EffectBackendContext } from "../../../../packages/runtime/src/plugins/effects.ts";

let root: string | undefined;
afterEach(() => root && rmSync(root, { recursive: true, force: true }));

function setup() {
  root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-write-folders-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  return { root, workspace };
}

const context = { assertCurrent() {} } as unknown as EffectBackendContext;
const write = (path: string) =>
  ({ kind: "workspace.write", path, expectedDigest: null, newText: "x\n" }) as const;
const run = async (workspace: string, path: string) =>
  (await createWriteBackend(workspace).prepare(write(path), context)).dispatch();

it("creates every missing parent folder inside the workspace", async () => {
  const { workspace } = setup();
  await run(workspace, "a/b/c.json");
  expect(readFileSync(join(workspace, "a/b/c.json"), "utf8")).toBe("x\n");
});

it("refuses a folder reached through a symlink out of the workspace, creating nothing", async () => {
  const { root: base, workspace } = setup();
  const outside = join(base, "outside");
  mkdirSync(outside);
  symlinkSync(outside, join(workspace, "link"));
  await expect(run(workspace, "link/deep/c.json")).rejects.toThrow("outside-workspace");
  expect(existsSync(join(outside, "deep"))).toBe(false);
});

it("refuses a path that climbs out with .. and a parent that is a file", async () => {
  const { workspace } = setup();
  writeFileSync(join(workspace, "file"), "");
  await expect(run(workspace, "../x/c.json")).rejects.toThrow("outside-workspace");
  await expect(run(workspace, "file/c.json")).rejects.toThrow("folder-missing");
  expect(existsSync(join(workspace, "..", "x"))).toBe(false);
});

it("names the folders it would create in the approval text, and none when they exist", () => {
  const { workspace } = setup();
  const effect = write(".sypi/allow.json");
  expect(JSON.parse(describeWrite(workspace, effect))).toMatchObject({
    createsFolders: [".sypi/"],
  });
  mkdirSync(join(workspace, ".sypi"));
  expect(JSON.parse(describeWrite(workspace, effect))).not.toHaveProperty("createsFolders");
  expect(JSON.parse(describeWrite(workspace, write("n/m/f.txt")))).toMatchObject({
    createsFolders: ["n/", "n/m/"],
  });
});

it("a denied approval creates nothing: describing and preparing never make folders", async () => {
  const { workspace } = setup();
  describeWrite(workspace, write("d/e/f.txt"));
  await createWriteBackend(workspace).prepare(write("d/e/f.txt"), context);
  expect(existsSync(join(workspace, "d"))).toBe(false);
});
