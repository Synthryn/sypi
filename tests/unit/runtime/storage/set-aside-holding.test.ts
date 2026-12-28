import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { setAsideHolding } from "../../../../packages/runtime/src/storage/journal/recovery.ts";

it("names only the set-aside journals that still mention the deleted session", () => {
  const folder = mkdtempSync(join(tmpdir(), "set-aside-"));
  try {
    const journal = join(folder, "journal.sqlite");
    writeFileSync(journal, "session-a");
    writeFileSync(`${journal}.bad-1`, "text of session-a");
    writeFileSync(`${journal}.bad-2`, "text of session-b");
    expect(setAsideHolding(journal, "session-a")).toEqual([`${journal}.bad-1`]);
  } finally {
    rmSync(folder, { recursive: true });
  }
});
