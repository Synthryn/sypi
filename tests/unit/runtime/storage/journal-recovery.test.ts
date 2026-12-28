import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import type * as Fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
// Called directly where a stand-in is needed: openJournal runs it in a worker, out of their reach.
import { openDatabase } from "../../../../packages/runtime/src/storage/journal/open.ts";
import type * as Salvage from "../../../../packages/runtime/src/storage/journal/salvage.ts";
import { takeStartupNotices } from "../../../../packages/runtime/src/storage/startup-notices.ts";

const faults = vi.hoisted(() => ({
  during: undefined as ((target: DatabaseSync) => void) | undefined,
  /** Renames still allowed before the process "dies". */
  renames: Number.POSITIVE_INFINITY,
}));
vi.mock("../../../../packages/runtime/src/storage/journal/salvage.ts", async (original) => {
  const real = await original<typeof Salvage>();
  return {
    ...real,
    salvage: (...[source, target]: Parameters<typeof Salvage.salvage>) => {
      faults.during?.(target);
      return real.salvage(source, target);
    },
  };
});
vi.mock("node:fs", async (original) => {
  const real = await original<typeof Fs>();
  return {
    ...real,
    renameSync: (from: string, to: string) => {
      if (faults.renames-- <= 0) throw new Error("killed");
      real.renameSync(from, to);
    },
  };
});

let root: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-salvage-"));
  file = join(root, "journal.sqlite");
});
afterEach(() => {
  faults.during = undefined;
  faults.renames = Number.POSITIVE_INFINITY;
  rmSync(root, { recursive: true, force: true });
});

const scope = (submissionId: string) => ({
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
  clientId: "client",
  submissionId,
});

async function fill(): Promise<void> {
  const journal = await openJournal(file);
  for (let n = 0; n < 600; n++) await journal.admit({ scope: scope(`turn-${n}`), payload: { n } });
  await journal.close();
}
const cutTail = () => truncateSync(file, statSync(file).size - 8192);

/** Starts as the next run does and counts the turns it has. */
async function turnsAfterStart(directory = root): Promise<number> {
  const { database } = await openDatabase(join(directory, "journal.sqlite"));
  try {
    const row = database.prepare("SELECT count(*) AS n FROM journal_submissions").get();
    return Number(row?.["n"]);
  } finally {
    database.close();
  }
}
const leftovers = () => readdirSync(root).filter((name) => /bad-|recovering/u.test(name));

it.each([
  ["the disk is full", "database or disk is full", 13],
  ["the disk reports an I/O error", "disk I/O error", 778],
])("leaves a damaged journal in place when %s, and saves it later", async (_, message, errcode) => {
  await fill();
  cutTail();
  const damaged = readFileSync(file);

  faults.during = () => {
    throw Object.assign(new Error(message), { code: "ERR_SQLITE_ERROR", errcode });
  };
  await expect(openDatabase(file)).rejects.toThrow(message);
  expect(readFileSync(file)).toEqual(damaged);
  expect(leftovers()).toEqual([]);
  expect(takeStartupNotices(root)).toEqual([]);

  faults.during = undefined;
  expect(await turnsAfterStart()).toBeGreaterThan(500);
});

it("leaves a damaged journal in place when SQLite itself runs out of space", async () => {
  await fill();
  cutTail();
  const damaged = readFileSync(file);
  faults.during = (target) => target.exec("PRAGMA max_page_count = 1");
  await expect(openDatabase(file)).rejects.toThrow(/full/u);
  expect(readFileSync(file)).toEqual(damaged);
  expect(leftovers()).toEqual([]);
});

it("leaves a damaged journal in place when the new one cannot be completed", async () => {
  await fill();
  cutTail();
  const damaged = readFileSync(file);
  // Keeps the saved rows out of the new journal's main file, as a disk that fills then does.
  let reader: DatabaseSync | undefined;
  faults.during = () => {
    reader = new DatabaseSync(`${file}.recovering`);
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM journal_submissions").get();
  };
  try {
    await expect(openDatabase(file)).rejects.toThrow("could not be completed");
  } finally {
    reader?.close();
  }
  expect(readFileSync(file)).toEqual(damaged);
  expect(leftovers()).toEqual([]);

  faults.during = undefined;
  expect(await turnsAfterStart()).toBeGreaterThan(500);
});

it("keeps the damaged journal when another SyPi made a new one halfway through the swap", async () => {
  await fill();
  cutTail();
  const damaged = readFileSync(file);
  // Dies with the damaged journal aside and the new one not yet in place.
  // The renames before that: the new journal, then the damaged one's WAL, then the damaged one.
  faults.renames = 3;
  await expect(openDatabase(file)).rejects.toThrow("killed");
  faults.renames = Number.POSITIVE_INFINITY;
  expect(readdirSync(root)).not.toContain("journal.sqlite");
  writeFileSync(file, "made meanwhile");

  expect(await turnsAfterStart()).toBeGreaterThan(500);
  const aside = leftovers()
    .filter((name) => !name.endsWith("-wal"))
    .map((name) => readFileSync(join(root, name)));
  expect(aside).toHaveLength(2);
  expect(aside).toContainEqual(damaged);
  expect(aside).toContainEqual(Buffer.from("made meanwhile"));
});

it("recovers on the next start when it was killed while saving", async () => {
  await fill();
  cutTail();
  const killed = join(root, "killed");
  // The files exactly as a kill at this moment leaves them.
  faults.during = () => {
    mkdirSync(killed);
    for (const name of readdirSync(root).filter((entry) => entry.startsWith("journal")))
      cpSync(join(root, name), join(killed, name));
  };
  await turnsAfterStart();
  faults.during = undefined;

  expect(await turnsAfterStart(killed)).toBeGreaterThan(500);
  expect(takeStartupNotices(killed).join()).toContain("was damaged");
});

it("finishes the swap on the next start wherever it was killed", async () => {
  await fill();
  cutTail();
  const damaged = readFileSync(file);
  const pristine = mkdtempSync(join(tmpdir(), "sypi-pristine-"));
  try {
    cpSync(file, join(pristine, "journal.sqlite"));
    let stops = 0;
    for (; ; stops++) {
      rmSync(root, { recursive: true });
      cpSync(pristine, root, { recursive: true });
      writeFileSync(`${file}-wal`, "");
      faults.renames = stops;
      const finished = await openDatabase(file).then(
        ({ database }) => (database.close(), true),
        () => false,
      );
      faults.renames = Number.POSITIVE_INFINITY;

      expect(await turnsAfterStart()).toBeGreaterThan(500);
      expect(takeStartupNotices(root).join()).toContain("was damaged");
      const aside = leftovers().filter((name) => /bad-\d+$/u.test(name));
      expect(aside).toHaveLength(1);
      expect(readFileSync(join(root, aside[0] ?? ""))).toEqual(damaged);
      expect(leftovers().filter((name) => /\.new$|recovering/u.test(name))).toEqual([]);
      if (finished) break;
    }
    expect(stops).toBeGreaterThanOrEqual(3);
  } finally {
    rmSync(pristine, { recursive: true, force: true });
  }
});

it("starts whichever page is damaged, and never calls an empty journal a saved one", async () => {
  await fill();
  const whole = readFileSync(file);
  const pages = whole.length / 4096;
  for (let page = 1; page < pages; page++) {
    rmSync(root, { recursive: true });
    mkdirSync(root);
    // No runtime-id file: every home from before it existed.
    writeFileSync(file, Buffer.from(whole).fill(0, page * 4096, (page + 1) * 4096));
    const turns = await turnsAfterStart();
    const notice = takeStartupNotices(root).join();
    expect({ page, turns, empty: notice.includes("Nothing could be read") }).toEqual({
      page,
      turns,
      empty: turns === 0,
    });
  }
  // test-lint-allow no-timeout-override: one runtime start per database page
}, 120_000);

it("refuses a damaged journal from a newer SyPi and leaves it alone", async () => {
  await fill();
  const database = new DatabaseSync(file);
  database.exec("UPDATE journal_meta SET value = 'journal-candidate-v99' WHERE key = 'format'");
  database.exec("CREATE TABLE from_the_future (id TEXT) STRICT");
  database.close();
  cutTail();
  const damaged = readFileSync(file);

  await expect(openDatabase(file)).rejects.toThrow(/newer SyPi/u);
  expect(readFileSync(file)).toEqual(damaged);
  expect(leftovers()).toEqual([]);
});

it("keeps the recovered journal and the damaged one private", async () => {
  await fill();
  cutTail();
  chmodSync(file, 0o644);
  await turnsAfterStart();
  const journals = readdirSync(root).filter((entry) => entry.startsWith("journal.sqlite"));
  expect(journals.length).toBeGreaterThan(1);
  for (const name of journals)
    expect([name, statSync(join(root, name)).mode & 0o777]).toEqual([name, 0o600]);
});
