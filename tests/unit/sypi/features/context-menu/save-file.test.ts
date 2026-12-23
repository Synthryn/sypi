import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import { saveCode } from "../../../../../apps/sypi/src/features/context-menu/save-file.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(): { readonly root: string; readonly outside: string } {
  const base = mkdtempSync(join(tmpdir(), "sypi-save-"));
  temporaryRoots.push(base);
  const root = join(base, "ws");
  const outside = join(base, "elsewhere");
  mkdirSync(root);
  mkdirSync(outside);
  return { root, outside };
}

describe("saving a code block", () => {
  it("writes inside the workspace, creating folders, with a closing newline", async () => {
    const { root } = workspace();
    const result = await saveCode(root, "notes/snippet.ts", "const a = 1;", false);
    expect(result).toEqual({ ok: true, path: join(root, "notes", "snippet.ts") });
    expect(readFileSync(join(root, "notes", "snippet.ts"), "utf8")).toBe("const a = 1;\n");
  });

  it("does not replace a file until told to", async () => {
    const { root } = workspace();
    writeFileSync(join(root, "a.txt"), "old");
    expect(await saveCode(root, "a.txt", "new", false)).toMatchObject({
      ok: false,
      reason: "exists",
    });
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("old");
    expect(await saveCode(root, "a.txt", "new", true)).toMatchObject({ ok: true });
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("new\n");
  });

  it("refuses names that leave the workspace, by path, by absolute path and through links", async () => {
    const { root, outside } = workspace();
    symlinkSync(outside, join(root, "link"), "junction");
    writeFileSync(join(outside, "target.txt"), "keep");
    symlinkSync(join(outside, "target.txt"), join(root, "file-link.txt"));
    for (const name of [
      "../escape.txt",
      join(outside, "abs.txt"),
      "link/inside.txt",
      "file-link.txt",
    ]) {
      expect(await saveCode(root, name, "x", true)).toMatchObject({ ok: false, reason: "outside" });
    }
    expect(readFileSync(join(outside, "target.txt"), "utf8")).toBe("keep");
  });

  it("refuses an empty name or a folder", async () => {
    const { root } = workspace();
    expect(await saveCode(root, "  ", "x", false)).toMatchObject({ ok: false, reason: "invalid" });
    expect(await saveCode(root, "dir/", "x", false)).toMatchObject({
      ok: false,
      reason: "invalid",
    });
  });
});
