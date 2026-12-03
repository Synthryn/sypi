import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { placeOf } from "../../../../apps/sypi/src/acp/mapping.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const workspace = (): string => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-acp-map-"));
  roots.push(root);
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "old\n");
  return root;
};

describe("placeOf", () => {
  it("shows a write as a diff against the file now, and a new file as a creation", () => {
    const root = workspace();
    expect(placeOf(root, "write", { path: "src/a.ts", content: "new\n" })).toEqual({
      locations: [{ path: join(root, "src", "a.ts") }],
      diff: { type: "diff", path: join(root, "src", "a.ts"), oldText: "old\n", newText: "new\n" },
    });
    expect(placeOf(root, "write", { path: "src/b.ts", content: "fresh" }).diff).toMatchObject({
      oldText: null,
      newText: "fresh",
    });
  });

  it("builds no diff for an edit: its replacement may be patch text, not the file", () => {
    const root = workspace();
    const patch = "@@ -1,1 +1,1 @@\n-old\n+new\n";
    expect(placeOf(root, "edit", { path: "src/a.ts", replacement: patch })).toEqual({
      locations: [{ path: join(root, "src", "a.ts") }],
    });
  });

  it("does not read through a link that leaves the workspace, and reads one that stays", () => {
    const root = workspace();
    const outside = mkdtempSync(join(realpathSync(tmpdir()), "sypi-acp-out-"));
    roots.push(outside);
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "out.txt"));
    symlinkSync(join(root, "src", "a.ts"), join(root, "in.txt"));
    expect(placeOf(root, "write", { path: "out.txt", content: "x" })).toEqual({ locations: [] });
    expect(placeOf(root, "write", { path: "in.txt", content: "x" }).diff).toMatchObject({
      oldText: "old\n",
    });
  });

  it("names nothing outside the workspace, and no diff for a read", () => {
    const root = workspace();
    expect(placeOf(root, "edit", { path: "../elsewhere.ts", replacement: "x" })).toEqual({
      locations: [],
    });
    expect(placeOf(root, "read", { path: "src/a.ts" }).diff).toBeUndefined();
  });
});
