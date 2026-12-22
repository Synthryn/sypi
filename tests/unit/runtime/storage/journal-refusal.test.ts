import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";

it("does not claim to refuse migration when a database is not a journal", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-refusal-"));
  try {
    const path = join(root, "journal.sqlite");
    const other = new DatabaseSync(path);
    other.exec("CREATE TABLE notes (body TEXT)");
    other.close();
    await expect(openJournal(path)).rejects.toThrow(
      "unrecognized SQLite journal schema; refusing to open it",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
