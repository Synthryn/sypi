import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadTemplates } from "../../../../../apps/sypi/src/features/prompts/templates.ts";

describe("an unreadable prompt", () => {
  it("is left out and reported, not loaded empty", async () => {
    const folder = mkdtempSync(join(tmpdir(), "sypi-prompts-"));
    writeFileSync(join(folder, "good.md"), "hello");
    writeFileSync(join(folder, "locked.md"), "secret");
    chmodSync(join(folder, "locked.md"), 0);
    const reported: string[] = [];
    const list = await loadTemplates([{ path: folder, source: "global" }], (path) =>
      reported.push(path),
    );
    rmSync(folder, { recursive: true, force: true });
    expect(list.map((t) => t.name)).toEqual(["good"]);
    expect(reported).toEqual([join(folder, "locked.md")]);
  });
});
