import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createStatsBook } from "../../../../../apps/sypi/src/features/ledger/book.ts";
import { fileStorage } from "../../../../../apps/sypi/src/features/ledger/file-storage.ts";
import { emptyLedger } from "../../../../../apps/sypi/src/features/ledger/ledger.ts";

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const asides = (path: string): string[] =>
  readdirSync(dirname(path))
    .filter((name) => name.startsWith(`${basename(path)}.bad-`))
    .map((name) => join(dirname(path), name));

describe("stored ledger", () => {
  it("sets an unreadable file aside before the book writes its own", () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-ledger-"));
    const path = join(dir, "stats-ledger.json");
    writeFileSync(path, "{ truncated");

    const book = createStatsBook(fileStorage(path));
    book.commit();
    book.flush();

    expect(readFileSync(asides(path)[0] as string, "utf8")).toBe("{ truncated");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(emptyLedger());
  });

  it("reads a good ledger without setting anything aside", () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-ledger-"));
    const path = join(dir, "stats-ledger.json");
    writeFileSync(path, JSON.stringify(emptyLedger()));

    createStatsBook(fileStorage(path));

    expect(asides(path)).toEqual([]);
  });

  it("keeps every damaged copy when the ledger is damaged again", () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-ledger-"));
    const path = join(dir, "stats-ledger.json");
    writeFileSync(path, "first damage");
    createStatsBook(fileStorage(path));
    writeFileSync(path, "second damage");
    createStatsBook(fileStorage(path));

    expect(
      asides(path)
        .map((file) => readFileSync(file, "utf8"))
        .toSorted(),
    ).toEqual(["first damage", "second damage"]);
  });

  it("refuses a ledger it cannot read instead of starting an empty one over it", () => {
    dir = mkdtempSync(join(tmpdir(), "sypi-ledger-"));
    const path = join(dir, "stats-ledger.json");
    mkdirSync(path);

    expect(() => createStatsBook(fileStorage(path))).toThrow(/EISDIR/u);
    expect(existsSync(path)).toBe(true);
  });
});
