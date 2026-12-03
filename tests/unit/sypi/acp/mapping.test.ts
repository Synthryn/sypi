import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
  it("shows an edit as a diff against the file now, and a new file as a creation", () => {
    const root = workspace();
    expect(placeOf(root, "edit", { path: "src/a.ts", replacement: "new\n" })).toEqual({
      locations: [{ path: join(root, "src", "a.ts") }],
      diff: { type: "diff", path: join(root, "src", "a.ts"), oldText: "old\n", newText: "new\n" },
    });
    expect(placeOf(root, "write", { path: "src/b.ts", content: "fresh" }).diff).toMatchObject({
      oldText: null,
      newText: "fresh",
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
