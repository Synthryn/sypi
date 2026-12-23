import type * as FsPromises from "node:fs/promises";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { loadTemplates } from "../../../../../apps/sypi/src/features/prompts/templates.ts";

// The refusal is faked: file modes do not stop root, or anyone on Windows, from reading.
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>();
  return {
    ...real,
    readFile: (path: string, encoding: BufferEncoding) =>
      path.endsWith("locked.md")
        ? Promise.reject(Object.assign(new Error("permission denied"), { code: "EACCES" }))
        : real.readFile(path, encoding),
  };
});

describe("an unreadable prompt", () => {
  it("is left out and reported, not loaded empty", async () => {
    const folder = mkdtempSync(join(tmpdir(), "sypi-prompts-"));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    writeFileSync(join(folder, "good.md"), "hello");
    writeFileSync(join(folder, "locked.md"), "secret");
    const reported: string[] = [];
    const list = await loadTemplates([{ path: folder, source: "global" }], (path) =>
      reported.push(path),
    );
    expect(list.map((t) => t.name)).toEqual(["good"]);
    expect(reported).toEqual([join(folder, "locked.md")]);
  });
});
