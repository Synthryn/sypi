import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";

it("runtimes opening one fresh home at once all get the journal", async () => {
  for (let round = 0; round < 5; round++) {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-race-"));
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () => openJournal(join(root, "journal.sqlite"))),
      );
      expect(results.filter((r) => r.status === "rejected").map((r) => String(r.reason))).toEqual(
        [],
      );
      for (const r of results) if (r.status === "fulfilled") await r.value.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 60_000);
