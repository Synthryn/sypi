import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ovnfs, ovnfsPath } from "../../../../packages/runtime/src/sessions/child-cow.ts";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

function tool(folder: string, name: string, mode: number, body = "#!/bin/sh\necho ran\n"): string {
  const file = join(folder, name);
  writeFileSync(file, body);
  chmodSync(file, mode);
  return file;
}

it("uses the configured executable, else the one on the PATH", async () => {
  root = mkdtempSync(join(tmpdir(), "sypi-cow-"));
  const onPath = tool(root, "ovnfs", 0o755);
  const custom = tool(root, "custom-ovnfs", 0o755, "#!/bin/sh\necho custom\n");
  expect(ovnfsPath("", root)).toBe(onPath);
  expect(ovnfsPath(custom, root)).toBe(custom);
  expect(ovnfsPath("", join(root, "empty"))).toBeUndefined();
  expect((await ovnfs(["x"], root, custom)).trim()).toBe("custom");
});

it("reports a configured path that is not executable as unavailable, without trying the PATH", async () => {
  root = mkdtempSync(join(tmpdir(), "sypi-cow-"));
  tool(root, "ovnfs", 0o755);
  const plain = tool(root, "plain", 0o644);
  expect(ovnfsPath(plain, root)).toBeUndefined();
  expect(ovnfsPath(root, root)).toBeUndefined();
  await expect(ovnfs(["x"], root, plain)).rejects.toThrow(plain);
});
