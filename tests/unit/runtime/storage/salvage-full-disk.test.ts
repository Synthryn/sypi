import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { openDatabase } from "../../../../packages/runtime/src/storage/journal/open.ts";
import type * as Salvage from "../../../../packages/runtime/src/storage/journal/salvage.ts";

const disk = vi.hoisted(() => ({ full: false }));
vi.mock("../../../../packages/runtime/src/storage/journal/salvage.ts", async (original) => {
  const real = await original<typeof Salvage>();
  return {
    ...real,
    salvage: (...[source, target]: Parameters<typeof Salvage.salvage>) => {
      // SQLite itself then answers "database or disk is full".
      if (disk.full) target.exec("PRAGMA max_page_count = 1");
      return real.salvage(source, target);
    },
  };
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-salvage-"));
  disk.full = false;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const scope = (submissionId: string) => ({
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
  clientId: "client",
  submissionId,
});

it("puts a damaged journal back when the disk is full, and saves it once there is space", async () => {
  const file = join(root, "journal.sqlite");
  const journal = await openJournal(file);
  for (let n = 0; n < 600; n++) await journal.admit({ scope: scope(`turn-${n}`), payload: { n } });
  await journal.close();
  truncateSync(file, statSync(file).size - 8192);
  const damaged = readFileSync(file);

  disk.full = true;
  // Called directly: openJournal runs it in a worker, which the stand-in above cannot reach.
  await expect(openDatabase(file)).rejects.toThrow(/full/u);
  expect(readFileSync(file)).toEqual(damaged);
  expect(readdirSync(root).filter((name) => name.includes(".bad-"))).toEqual([]);

  disk.full = false;
  const recovered = await openJournal(file);
  try {
    expect(await recovered.readSubmission(scope("turn-0"))).toBeDefined();
  } finally {
    await recovered.close();
  }
});
