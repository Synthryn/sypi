import { basename, dirname, join } from "node:path";
import { expect, it } from "vitest";
import { readsWorkspace } from "../../../../packages/runtime/src/addresses/run.ts";
import type { ManagedFileUserPolicy } from "../../../../packages/runtime/src/tools/managed-files/types.ts";

const reads = (directory: string, root: string): boolean => {
  const policy = {
    grants: [{ id: "files", directory, operations: ["read"] }],
  } as unknown as ManagedFileUserPolicy;
  return readsWorkspace(policy, root);
};

it("a relative read grant never opens the repository, wherever the runtime was started", () => {
  const cwd = process.cwd();
  // Started above the workspace with `src` allowed: the person allowed `<cwd>/src/app/src`.
  expect(reads("src", join(cwd, "src", "app"))).toBe(false);
  // A second window opened in the allowed folder itself: its own grant is `<cwd>/src/src`.
  expect(reads("src", join(cwd, "src"))).toBe(false);
  expect(reads(".", cwd)).toBe(false);
});

it("an absolute read grant opens the repository only when it covers the whole workspace", () => {
  const root = process.cwd();
  expect(reads(root, root)).toBe(true);
  expect(reads(dirname(root), root)).toBe(true);
  expect(reads(join(root, "src"), root)).toBe(false);
  expect(reads(join(dirname(root), `${basename(root)}-other`), root)).toBe(false);
});
